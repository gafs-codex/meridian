import { supabase } from "./supabase";

const API = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

async function authHeaders() {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error("Please sign in to check out.");
    return { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` };
}

export async function startTestPayCheckout({ cartItems, shipping, tax, shippingMethod, customer }) {
    const response = await fetch(`${API}/api/testpay/checkout`, {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ cartItems, shipping, tax, shippingMethod, customer }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? "Couldn't start the payment.");
    window.location.href = data.checkoutUrl; // on to TestPay's checkout
}

export async function confirmTestPay(orderId) {
    const response = await fetch(`${API}/api/testpay/confirm`, {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ orderId }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? "Couldn't check the payment.");
    return data.status; // "paid" | "pending" | "canceled" | "expired" | ...
}