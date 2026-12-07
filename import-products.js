
import { createClient } from "@supabase/supabase-js";
import { readFile } from "node:fs/promises";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const supabaseUrl = process.env.VITE_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
    throw new Error("Missing Supabase URL or service role key in .env");
}

const supabase = createClient(supabaseUrl, supabaseKey);

async function importProducts() {
    const file = await readFile("./src/data/products/products.json", "utf8");
    const products = JSON.parse(file);

    const rows = products.map((product) => ({
        id: product.id,
        slug: product.slug,
        name: product.name,
        price: product.price,
        compare_at: product.compareAt ?? null,
        category: product.category,
        description: product.description,
        collection: product.collection,
        rating: product.rating,
        review_count: product.reviewCount,
        stock: product.stock,
        is_new: product.isNew,
        colors: product.colors,
        sizes: product.sizes,
        images: product.images,
        details: product.details,
    }));

    const { data, error } = await supabase
        .from("products")
        .upsert(rows, { onConflict: "id" })
        .select("id, name");

    if (error) {
        console.error("Import failed:", error.message);
        process.exitCode = 1;
        return;
    }

    console.log(`Successfully imported ${data.length} products.`);
}

importProducts();
