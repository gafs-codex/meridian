import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useCart } from "../context/CartContext";
import { confirmTestPay } from "../lib/testpay";

const UNPAID = {
    pending: "We haven't received your payment yet. If you closed the TestPay tab, go back to checkout and try again.",
    canceled: "The payment was canceled. You haven't been charged.",
    expired: "The payment link expired. You haven't been charged. Please start again from checkout.",
    mismatch: "The amount paid doesn't match your order, so we couldn't confirm it. Please contact us with your order reference.",
    unknown: "We couldn't match this payment to your order.",
};

export default function TestPayReturn() {
    const [params] = useSearchParams();
    const orderId = params.get("order");
    const { clearCart } = useCart();
    const clearRef = useRef(clearCart);
    clearRef.current = clearCart;

    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState({ view: "checking" });

    useEffect(() => {
        if (!orderId) {
            setState({ view: "missing" });
            return;
        }
        let active = true;
        confirmTestPay(orderId)
            .then((status) => {
                if (!active) return;
                if (status === "paid") {
                    clearRef.current(); // only after TestPay confirms
                    setState({ view: "paid" });
                } else {
                    setState({ view: "unpaid", status });
                }
            })
            .catch((error) => {
                if (active) {
                    setState({
                        view: "error",
                        message:
                            error instanceof TypeError
                                ? "Can't reach the store server. Check your connection and try again."
                                : error.message,
                    });
                }
            });
        return () => {
            active = false;
        };
    }, [orderId, attempt]);

    function checkAgain() {
        setState({ view: "checking" });
        setAttempt((n) => n + 1);
    }

    let content;
    if (state.view === "checking") {
        content = (
            <>
                <div className="checkout-success-icon">…</div>
                <p className="eyebrow">Please wait</p>
                <h1>Confirming your payment</h1>
                <p>We're checking with TestPay. This only takes a moment.</p>
            </>
        );
    } else if (state.view === "paid") {
        content = (
            <>
                <div className="checkout-success-icon">✓</div>
                <p className="eyebrow">Order confirmed</p>
                <h1>Thank you for your order</h1>
                <p>Your TestPay payment was received and your order is being prepared.</p>
                <p>
                    Order reference
                    <strong>{orderId}</strong>
                </p>
                <Link className="checkout-success-link" to="/home">Continue shopping</Link>
            </>
        );
    } else if (state.view === "unpaid") {
        content = (
            <>
                <div className="checkout-success-icon">!</div>
                <p className="eyebrow">Payment not completed</p>
                <h1>Your order isn't paid yet</h1>
                <p>{UNPAID[state.status] ?? UNPAID.unknown}</p>
                <div className="checkout-success-actions">
                    <Link className="checkout-success-link" to="/home/checkout">Back to checkout</Link>
                    {state.status === "pending" && (
                        <button type="button" className="checkout-success-link" onClick={checkAgain}>
                            Check again
                        </button>
                    )}
                </div>
            </>
        );
    } else if (state.view === "error") {
        content = (
            <>
                <div className="checkout-success-icon">!</div>
                <p className="eyebrow">Something went wrong</p>
                <h1>We couldn't check your payment</h1>
                <p role="alert">{state.message}</p>
                <button type="button" className="checkout-success-link" onClick={checkAgain}>Try again</button>
            </>
        );
    } else {
        content = (
            <>
                <div className="checkout-success-icon">?</div>
                <p className="eyebrow">Order not found</p>
                <h1>We couldn't find your order</h1>
                <Link className="checkout-success-link" to="/home">Back to the store</Link>
            </>
        );
    }

    return (
        <section className="checkout-success">
            <div className="checkout-success-inner">{content}</div>
        </section>
    );
}