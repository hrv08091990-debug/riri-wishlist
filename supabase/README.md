# Supabase server migration

This folder contains schema and server code only. No catalog, credentials, private photographs, or personal data belong in the repository.

Apply `migrations/202611300001_wishlist.sql` to a dedicated Supabase project. All application tables have RLS enabled and revoke direct access from PUBLIC, anon and authenticated. All `wishlist_*` RPCs are service-role only. The migration also creates the private `wishlist-images` bucket.

Deploy `functions/wishlist-api` with the supplied `verify_jwt=false` configuration. The handler manually checks its separate guest capability tokens and Supabase owner JWTs. Do not remove that authorization. Owner identity must come from Auth `getUser()` and a verified email matched against server-only OWNER_EMAIL, never from browser-supplied identity headers.

Configure the names in `.env.example` through private environment variables or Supabase secrets management. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the Edge runtime. Use independent high-entropy HMAC, encryption, and maintenance secrets. ALLOWED_ORIGINS is a comma-separated list of exact frontend origins without paths or wildcards. PUBLIC_SITE_URL is the full Pages URL including repository subpath and trailing slash.

Configure Auth redirect URLs for the final frontend URL with `?studio=1`. Only Studio uses email magic links. Guests enter the shared code and never register.

Upload product photographs privately under opaque object paths. A privileged migration script then calls `wishlist_import_snapshot` with full snake_case item rows, event rows and allowed settings. It locks application tables, refuses a nonempty target, and returns `alreadyImported:true` for an exact source-marker retry without overwriting rows. Active reservations need an explicit identity/cancellation transition plan and must not be silently imported.

Image presentation is catalog metadata, independent of signed URLs or object names. Import rows may include `image_style` (`cutout` or `organic`), `image_zoom` (1.3–1.5), `image_position` (two integer percentages from 0 to 100, such as `50% 58%`), and nullable `image_crop`. The crop is a JSON object `{x,y,width,height}` with numeric coordinates normalized to the source image: x/y in 0–1, positive width/height at most 1, and the rectangle inside the source bounds (rounding tolerance 0.00001). Parse legacy JSON text to an object before importing. Missing import metadata uses `organic`, `1.45`, `50% 50%`, and null. The owner create/patch API accepts camelCase `imageStyle`, `imageZoom`, `imagePosition`, `imageCrop`; all item responses serialize the same camelCase fields. Omitted patch fields preserve existing presentation; `imageCrop:null` restores the whole image. No SKU-specific presentation rules belong in public source.

Price policy: `priceExact` is the current discounted RUB price for one offered product position. One set means the full set: never divide by its component count or multiply by cart/wishlist quantity. The importer prioritizes explicit current/sale metadata and a single selected Product Offer over regular/list/strikethrough data. It does not use basket totals, AggregateOffer ranges, unidentified variants, or component UnitPriceSpecification values. Regular-only data is not substituted for a current price.

Conditional prices require an explicit short source note. Recognized `priceNote`/`priceCondition`/discount/payment condition text or matching price metadata is preserved as plain text, at most 240 characters. If eligibility or an unattached condition cannot be reliably associated with the selected price, the importer skips that price for manual review. It does not claim that a conditional price is available to every guest. Owners may supply or clear an optional `priceNote`; SQL/import use the nullable snake_case `price_note` field (missing import notes default to null), and all item responses use camelCase `priceNote`.

The monthly workflow calls `/api/maintenance/refresh-prices` with its independent X-Wishlist-Maintenance capability, never the service-role key. It returns counts and a pagination offset only. The writer accepts only confirmed current single-offer RUB prices, including their explicit source note; it preserves the previous price, note and date if the exact source is blocked or the price/unit/currency/condition cannot be confirmed. Public workflow logs must not contain product identifiers.

`.github/workflows/refresh-prices.yml` runs on the first day of each month at 06:17 UTC and supports manual dispatch. Set the repository secret `WISHLIST_MAINTENANCE_TOKEN` to the same private value used by the Edge Function. It reuses the public repository variables `VITE_SUPABASE_URL` and optional `VITE_WISHLIST_API_URL`. `scripts/refresh-prices.mjs` follows the API's `nextOffset` until null, one item per request, and logs only aggregate totals. Invalid pagination, HTTP failure or a timeout stops the run without automatically retrying uncertain writes. No npm dependencies or privileged Supabase keys are used by the workflow. GitHub may disable schedules in public repositories after 60 days without repository activity; verify that this workflow stays enabled, or move the schedule to an independently managed scheduler before relying on long-term unattended updates.

Local validation:

```text
node --experimental-strip-types --test supabase/functions/wishlist-api/index.test.ts supabase/functions/wishlist-api/_shared/security.test.ts supabase/functions/wishlist-api/_shared/product-import.test.ts
node --test scripts/refresh-prices.test.mjs
node node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --allowImportingTsExtensions --module ESNext --moduleResolution Bundler --target ES2022 --lib ES2023,DOM supabase/functions/wishlist-api/index.ts
```

The API tests use injected fake database clients and fixture-only identities. They supplement PostgreSQL/RLS/transaction tests and do not establish hosted deployment readiness. No hosted resources are created by these checks.
