import { useState } from "react";
import { startTestPayCheckout } from "../lib/testpay";

export default function PayWithTestPay({ cartItems, shipping, tax, shippingMethod, customer, disabled = false }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function pay() {
        if (!cartItems?.length) {
            setError("Your bag is empty.");
            return;
        }
        setBusy(true);
        setError("");
        try {
            // On success the browser leaves for TestPay, so busy stays true
            await startTestPayCheckout({ cartItems, shipping, tax, shippingMethod, customer });
        } catch (err) {
            setError(
                err instanceof TypeError
                    ? "Can't reach the payment server. Check your connection and try again."
                    : err.message || "Couldn't start the payment."
            );
            setBusy(false);
        }
    }

    return (
        <div>
            <button type="button" className="pay-btn-alt" onClick={pay} disabled={busy || disabled}>
                {busy ? "Redirecting to TestPay..." : "Pay with TestPay"}
            </button>
            <p className="pay-note">Test payment. Nothing real is charged.</p>
            {error && <p role="alert" className="pay-error">{error}</p>}
        </div>
    );
}