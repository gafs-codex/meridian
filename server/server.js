import express from "express";
import cors from "cors";
import Stripe from "stripe";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";

dotenv.config({ path: "../.env.local" });


const app = express();

app.get("/health", (req, res) => {
    res.status(200).json({
        status: "ok",
        message: "Meridian payment server is running"
    });
});

app.get("/", (req, res) => {
    res.send("Meridian API is running!");
});

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);


const allowedOrigins = [
    "http://localhost:5173",
    "https://meridianstores.vercel.app"
];

app.use(cors({
    origin: function (origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
            return callback(null, true);
        }

        return callback(new Error("Not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));


// ── TestPay ────────────────────────────────────────────────
const supabaseAdmin = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    {
        auth: { persistSession: false },
    });

const TESTPAY_URL = (process.env.TESTPAY_URL || "").replace(/\/$/, "");
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:5173";
const TC_PER_USD = Number(process.env.TC_PER_USD || 1);
const toTC = (usd) => Math.round(Number(usd) * TC_PER_USD);

const SITE_PUBLIC_URL = (process.env.SITE_PUBLIC_URL || "https://meridianstores.vercel.app").replace(/\/$/, "");

// TestPay only accepts https images. Relative paths become full addresses on your live site.
function publicImage(src) {
    if (typeof src !== "string") return undefined;
    if (src.startsWith("https://")) return src;
    if (src.startsWith("/") && !src.startsWith("//")) return `${SITE_PUBLIC_URL}${src}`;
    return undefined;
}

async function getUser(req) {
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (!token) return null;
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    return error ? null : data.user;
}

async function fetchTestPayPayment(paymentId) {
    const response = await fetch(
        `${TESTPAY_URL}/api/public/v1/payments/${paymentId}`,
        {
            headers: {
                Authorization: `Bearer ${process.env.TESTPAY_API_KEY}`,
            },
            cache: "no-store",
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(
            data?.error?.message ??
            data?.message ??
            `TestPay returned ${response.status}`
        );
    }

    return data;
}

// Marks an order paid only if TestPay says so, for the right payment and the right amount.
// Safe to run more than once for the same order.
async function settleOrder(orderId, payment) {
    const { data: order } = await supabaseAdmin
        .from("orders")
        .select("id, total, status, testpay_payment_id")
        .eq("id", orderId)
        .maybeSingle();

    if (!order || order.testpay_payment_id !== payment.id) return "unknown";
    if (payment.status !== "paid") return payment.status;
    if (Number(payment.amount) !== toTC(order.total)) return "mismatch";

    if (order.status === "awaiting_payment") {
        await supabaseAdmin
            .from("orders")
            .update({ status: "processing" })
            .eq("id", orderId)
            .eq("status", "awaiting_payment");
    }
    return "paid";
}

function verifySignature(rawBody, header, secret) {
    if (!header || !secret) return false;
    const parts = {};
    for (const piece of header.split(",")) {
        const at = piece.indexOf("=");
        if (at > 0) parts[piece.slice(0, at).trim()] = piece.slice(at + 1).trim();
    }
    const expected = crypto.createHmac("sha256", secret).update(`${parts.t}.${rawBody}`, "utf8").digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(parts.v1 ?? "");
    const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300; // refuse replays
    return fresh && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Only fires once the server is on a public https address
app.post("/api/testpay/webhook", express.raw({ type: "*/*", limit: "100kb" }), async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    if (!verifySignature(rawBody, req.headers["testpay-signature"], process.env.TESTPAY_WEBHOOK_SECRET)) {
        return res.status(401).json({ error: "Bad signature" });
    }

    try {
        const event = JSON.parse(rawBody);
        const data = event.data ?? {};

        if (event.type === "payment.succeeded" && data.reference) {
            await settleOrder(data.reference, { id: data.id, status: "paid", amount: data.amount });
        } else if (event.type === "payment.refunded" && data.reference) {
            await supabaseAdmin
                .from("orders")
                .update({ status: "cancelled" })
                .eq("id", data.reference)
                .eq("testpay_payment_id", data.id)
                .eq("status", "processing");
        }
        res.json({ received: true });
    } catch (error) {
        console.error("TestPay webhook error:", error);
        res.status(500).json({ error: "Webhook failed" }); // TestPay will retry
    }
});

app.use(express.json());


// Start a TestPay checkout for the signed-in customer's cart
app.post("/api/testpay/checkout", async (req, res) => {
    try {
        const user = await getUser(req);
        if (!user) return res.status(401).json({ error: "Please sign in to check out." });

        const { cartItems, shipping = 0, tax = 0, shippingMethod = "Standard", customer = {} } = req.body ?? {};
        if (!Array.isArray(cartItems) || cartItems.length === 0 || cartItems.length > 50) {
            return res.status(400).json({ error: "Your cart is empty." });
        }

        // ⬇️ ADD HERE
        const required = ["fullName", "email", "address", "city", "postalCode", "country"];
        const missing = required.filter((k) => !String(customer[k] ?? "").trim());
        if (missing.length) {
            return res.status(400).json({ error: "Please fill in all required shipping details." });
        }
        if (!/^\S+@\S+\.\S+$/.test(customer.email)) {
            return res.status(400).json({ error: "Please enter a valid email address." });
        }

        // Prices come from YOUR database...

        // Prices come from YOUR database, never from the browser
        const ids = [...new Set(cartItems.map((item) => String(item.productId)))];
        const { data: products, error: productsError } = await supabaseAdmin
            .from("products")
            .select("id, name, price, images, stock")
            .in("id", ids);
        if (productsError) throw productsError;
        const byId = new Map(products.map((p) => [p.id, p]));

        let subtotal = 0;
        const lines = [];
        for (const item of cartItems) {
            const product = byId.get(String(item.productId));
            const quantity = Number(item.quantity);
            if (!product) return res.status(400).json({ error: "An item in your cart is no longer available." });
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
                return res.status(400).json({ error: "Invalid quantity in your cart." });
            }
            if (product.stock != null && quantity > product.stock) {
                return res.status(400).json({ error: `Only ${product.stock} of ${product.name} left in stock.` });
            }

            const image = Array.isArray(product.images) ? product.images[0] : null;

            const imageSrc =
                typeof image === "string"
                    ? image
                    : image?.src ?? image?.url ?? null;

            lines.push({
                product_id: product.id,
                product_name: product.name,
                product_image: publicImage(imageSrc) ?? null,
                price: Number(product.price),
                quantity,
                color: item.color || null,
                size: item.size || null,
            });
            subtotal += Number(product.price) * quantity;
        }

        // Shipping and tax still come from the browser, as in your Stripe route.
        // Move your shipping and tax rules onto the server before going live.
        const shippingCost = Number(shipping);
        const taxCost = Number(tax);
        if (![shippingCost, taxCost].every((n) => Number.isFinite(n) && n >= 0 && n <= 10000)) {
            return res.status(400).json({ error: "Invalid shipping or tax." });
        }

        const total = Math.round((subtotal + shippingCost + taxCost) * 100) / 100;
        const amountTC = toTC(total);
        if (amountTC < 1) return res.status(400).json({ error: "This order is too small to pay with TestPay." });

        const { data: order, error: orderError } = await supabaseAdmin
            .from("orders")
            .insert({
                user_id: user.id,
                status: "awaiting_payment",
                shipping: String(shippingMethod).slice(0, 40),
                total,
                payment_method: "testpay",
                full_name: customer.fullName ?? null,
                email: customer.email ?? user.email ?? null,
                address: customer.address ?? null,
                city: customer.city ?? null,
                postal_code: customer.postalCode ?? null,
                country: customer.country ?? null,
                phone: customer.phone ?? null,
            })
            .select("id")
            .single();
        if (orderError) throw orderError;

        const { error: itemsError } = await supabaseAdmin
            .from("order_items")
            .insert(lines.map((line) => ({ ...line, order_id: order.id })));
        if (itemsError) {
            await supabaseAdmin.from("orders").delete().eq("id", order.id);
            throw itemsError;
        }

        const items = lines.map((l) => ({
            name: String(l.product_name).slice(0, 120),                       // max 120 characters
            variant: [l.color, l.size].filter(Boolean).join(" · ").slice(0, 80) || undefined,
            quantity: l.quantity,
            amount: toTC(l.price * l.quantity),
            image: l.product_image ?? undefined,
        }));
        if (shippingCost > 0) items.push({ name: "Shipping", quantity: 1, amount: toTC(shippingCost) });
        if (taxCost > 0) items.push({ name: "Tax", quantity: 1, amount: toTC(taxCost) });

        // Rounding each line separately can leave the sum off by a few TC. Fix it on the largest line.
        const diff = amountTC - items.reduce((sum, i) => sum + i.amount, 0);
        if (diff !== 0) {
            const biggest = items.reduce((a, b) => (b.amount > a.amount ? b : a));
            biggest.amount += diff;
        }

        const response = await fetch(`${TESTPAY_URL}/api/public/v1/payments`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${process.env.TESTPAY_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                amount: amountTC,
                description: `Meridian order ${order.id.slice(0, 8)}`,
                reference: order.id,
                items,
                success_url: `${CLIENT_URL}/home/checkout/testpay?order=${order.id}`,
                cancel_url: `${CLIENT_URL}/home/checkout`,
                expires_in_hours: 1,
                // Only sent once your server has a public https address
                ...(process.env.TESTPAY_WEBHOOK_PUBLIC_URL ? { webhook_url: process.env.TESTPAY_WEBHOOK_PUBLIC_URL } : {}),
            }),
            cache: "no-store",
        });
        const responseText = await response.text();

        let payment = {};

        try {
            payment = JSON.parse(responseText);
        } catch {
            payment = { rawResponse: responseText };
        }

        console.log("TestPay API response:", {
            status: response.status,
            body: payment,
        });

        if (!response.ok) {
            await supabaseAdmin.from("orders").delete().eq("id", order.id);

            return res.status(502).json({
                error:
                    payment?.error?.message ??
                    payment?.message ??
                    "TestPay rejected the payment request.",
            });
        }

        if (!payment.id || !payment.checkout_url) {
            console.error("Unexpected TestPay response:", payment);

            await supabaseAdmin.from("orders").delete().eq("id", order.id);

            return res.status(502).json({
                error: "TestPay returned an incomplete payment response.",
            });
        }

        const { error: linkError } = await supabaseAdmin
            .from("orders")
            .update({ testpay_payment_id: payment.id })
            .eq("id", order.id);
        if (linkError) throw linkError;

        res.json({ checkoutUrl: payment.checkout_url, orderId: order.id });
    } catch (error) {
        console.error("TestPay checkout error:", error);
        res.status(500).json({ error: "Couldn't start the payment. Please try again." });
    }
});

// The return page calls this to find out if the customer really paid
app.post("/api/testpay/confirm", async (req, res) => {
    try {
        const user = await getUser(req);
        if (!user) return res.status(401).json({ error: "Please sign in." });

        const orderId = req.body?.orderId;
        const { data: order } = await supabaseAdmin
            .from("orders")
            .select("id, status, testpay_payment_id")
            .eq("id", orderId ?? "")
            .eq("user_id", user.id)
            .maybeSingle();
        if (!order) return res.status(404).json({ error: "Order not found." });

        if (order.status !== "awaiting_payment") {
            return res.json({ status: order.status === "cancelled" ? "canceled" : "paid" });
        }
        if (!order.testpay_payment_id) return res.json({ status: "pending" });

        const payment = await fetchTestPayPayment(order.testpay_payment_id);
        res.json({ status: await settleOrder(order.id, payment) });
    } catch (error) {
        console.error("TestPay confirm error:", error);
        res.status(502).json({ error: "Couldn't check the payment. Please try again." });
    }
});



app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        message: "Stripe server is running",
    });
});



app.post("/api/create-checkout-session", async (req, res) => {
    try {
        const {
            cartItems,
            shipping,
            tax,
            total,
        } = req.body;


        if (!cartItems || cartItems.length === 0) {
            return res.status(400).json({
                error: "Cart is empty.",
            });
        }


        // Convert your cart items into Stripe line items
        const lineItems = cartItems.map((item) => ({
            price_data: {
                currency: "usd",

                product_data: {
                    name: item.name,

                    metadata: {
                        product_id: String(item.productId),
                        color: item.color || "",
                        size: item.size || "",
                    },
                },

                unit_amount: Math.round(Number(item.price) * 100),
            },

            quantity: item.quantity,
        }));

        if (shipping > 0) {
            lineItems.push({
                price_data: {
                    currency: "usd",

                    product_data: {
                        name: "Shipping",
                    },

                    unit_amount: Math.round(
                        Number(shipping) * 100
                    ),
                },

                quantity: 1,
            });
        }


        if (tax > 0) {
            lineItems.push({
                price_data: {
                    currency: "usd",

                    product_data: {
                        name: "Tax",
                    },

                    unit_amount: Math.round(
                        Number(tax) * 100
                    ),
                },

                quantity: 1,
            });
        }


        const session = await stripe.checkout.sessions.create({
            mode: "payment",

            line_items: lineItems,

            success_url:
                "http://localhost:5173/home/checkout/success?session_id={CHECKOUT_SESSION_ID}",

            cancel_url:
                "http://localhost:5173/home/checkout",

            billing_address_collection: "required",

            metadata: {
                cart_total: String(total),
            },
        });


        res.json({
            url: session.url,
        });

    } catch (error) {

        console.error(
            "Stripe Checkout Session error:",
            error
        );

        res.status(500).json({
            error:
                error?.message ||
                "Unable to create Stripe Checkout Session.",
        });
    }
});

// -------------------------------------
// Verify Stripe Checkout Session
// -------------------------------------

app.get("/api/checkout-session/:sessionId", async (req, res) => {
    try {
        const { sessionId } = req.params;

        if (!sessionId) {
            return res.status(400).json({
                error: "Missing Checkout Session ID.",
            });
        }

        const session = await stripe.checkout.sessions.retrieve(
            sessionId
        );

        res.json({
            id: session.id,
            payment_status: session.payment_status,
            status: session.status,
            customer_email:
                session.customer_details?.email || null,
            amount_total: session.amount_total,
            currency: session.currency,
        });

    } catch (error) {
        console.error(
            "Stripe session verification error:",
            error
        );

        res.status(500).json({
            error:
                error?.message ||
                "Unable to verify Stripe session.",
        });
    }
});

const PORT = process.env.PORT || 4242;

app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
});