# Setup: GitHub (code) + Vercel (app) + Cloudflare R2 (private audio)

Ye route isliye hai: audio **private** rahegi (R2 bucket public nahi hoga),
phone par download nahi hogi, aur player kahin se bhi chalega. Muse ke
hosted page par Drive streaming CSP ki wajah se block thi — yahan wo rukawat
nahi hai kyunki stream tumhare apne Vercel domain se hoga.

```
Phone PWA (Vercel) ──GET /api/stream──▶ Vercel function (secrets yahan)
        ◀── 307 redirect, signed URL (12h) ──
Phone PWA ──Range requests──▶ Cloudflare R2 private bucket (book.mp3)
Phone PWA ──GET /api/transcript──▶ Vercel function ──▶ R2 transcript.json
```

**Secrets ka rule:** R2 access key/secret sirf (1) Vercel env vars aur
(2) tumhare PC ke rclone config me jayenge. Chat me, GitHub me, code me —
kabhi nahi.

---

## Step 1 — Cloudflare account + R2 bucket (tumhe karna hai, ~10 min)

1. [dash.cloudflare.com](https://dash.cloudflare.com) par account banao / login karo.
2. Left menu → **R2 Object Storage**. Pehli baar R2 on karne par Cloudflare
   **payment method maang sakta hai** free tier ke liye bhi — screen par jo
   likha aaye wahi sach hai, check karke aage badho. Free tier: 10 GB storage,
   egress (download bandwidth) free — 603 MB ki book aaram se aa jayegi.
3. **Create bucket** → naam: `audiobook-private` → location automatic.
4. Bucket banne ke baad **Settings** me confirm karo:
   - **Public access: OFF** rakho. `r2.dev` subdomain **enable mat karo**.
   - Koi custom domain jodne ki zaroorat nahi.
5. R2 overview page par **Account ID** dikhega — note kar lo
   (`R2_ACCOUNT_ID` env var me jayega; ye secret nahi hai).

## Step 2 — R2 API token (tumhe karna hai, ~3 min)

1. R2 page → **Manage R2 API Tokens** → **Create API Token**.
2. Permissions: **Object Read & Write**.
3. Scope: **Apply to specific buckets only** → `audiobook-private` chuno.
   (Poore account ka token mat banao.)
4. Create karne par **Access Key ID** aur **Secret Access Key** dikhenge.
   Secret sirf ek baar dikhta hai — password manager me save kar lo.
   Ye dono sirf Vercel env + rclone config me jayenge.

## Step 3 — MP3 upload: rclone se (dashboard se NAHI hoga)

⚠️ **Limit check (15 Dec 2026 ko verify kiya):** Cloudflare dashboard upload
~300 MB par rukta hai aur `wrangler r2 object put` ki limit 315 MB hai.
Book 603 MB hai — dono fail honge. **rclone** use karo (multipart upload,
beech me ruke toh resume ho jata hai).

1. PC par [rclone install](https://rclone.org/downloads/) karo.
2. Config banao — terminal me:
   ```bash
   rclone config
   ```
   - `n` (new remote) → naam: `r2`
   - Storage type: **Amazon S3** (`s3`)
   - Provider: **Cloudflare R2**
   - Access Key ID / Secret: Step 2 wale daalo (sirf tumhare PC par rehte hain)
   - Endpoint: `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`
   - Baaki sab default / Enter.
3. Book upload karo (603 MB, net speed ke hisaab se time lagega):
   ```bash
   rclone copyto "Belonging-A-Journey-of-Love-A.mp3" r2:audiobook-private/book.mp3 --s3-chunk-size 32M --progress
   ```
4. Synced text upload karo (pehle ghante ka transcript; file Muse se milegi
   `transcript-hour1.json` naam se — use `transcript.json` naam se chadhana hai):
   ```bash
   rclone copyto transcript-hour1.json r2:audiobook-private/transcript.json --progress
   ```
5. Chapters upload karo (43 real chapters, file Muse se milegi
   `chapters.json` naam se — bina iske player placeholder chapter dikhayega):
   ```bash
   rclone copyto chapters.json r2:audiobook-private/chapters.json --progress
   ```
6. Verify: `rclone ls r2:audiobook-private` — `book.mp3` (~603 MB),
   `transcript.json` aur `chapters.json` teeno dikhne chahiye.

> AWS CLI pasand hai toh: `aws configure` me wahi keys daal ke
> `aws s3 cp book.mp3 s3://audiobook-private/book.mp3 --endpoint-url https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`
> — multipart apne aap hoga.

## Step 4 — GitHub par code (tumhe karna hai, ~5 min)

1. GitHub par **private** repository banao (public bhi chalega code ke liye,
   lekin private hi rakho — title/design tumhara personal hai).
2. Is folder ka code push karo. `.gitignore` pehle se `private/`, `*.mp3`,
   `.env.local` ko rokta hai — push se pehle `git status` me confirm kar lo
   ki book/transcript list me nahi hai.

## Step 5 — Vercel deploy (tumhe karna hai, ~10 min)

1. [vercel.com](https://vercel.com) → **Add New → Project** → GitHub repo import karo.
2. Framework preset: **Vite** (auto-detect hoga). `vercel.json` pehle se hai —
   build command/output chhedna mat.
3. **Environment Variables** me ye sab daalo (Production):

   | Naam | Value | Kahan se milega |
   |---|---|---|
   | `VITE_STREAM_URL` | `/api/stream` | fixed |
   | `VITE_TRANSCRIPT_URL` | `/api/transcript` | fixed |
   | `VITE_AUDIOBOOK_TITLE` | `Belonging — A Journey of Love` | fixed |
   | `R2_ACCOUNT_ID` | tumhari account ID | Step 1.5 |
   | `R2_ACCESS_KEY_ID` | token ki access key | Step 2 |
   | `R2_SECRET_ACCESS_KEY` | token ka secret | Step 2 |
   | `R2_BUCKET` | `audiobook-private` | Step 1 |
   | `R2_OBJECT_KEY` | `book.mp3` | Step 3 |
   | `R2_TRANSCRIPT_KEY` | `transcript.json` | Step 3 |
   | `R2_CHAPTERS_KEY` | `chapters.json` | Step 3 |
   | `STREAM_MODE` | `redirect` | neeche samjhaya hai |
   | `APP_PASSWORD` | apna lamba password | **zaroor set karo** — bina iske link jiske paas gaya wo sun sakega (gate poori tarah band ho jata hai) |
   | `COOKIE_SECRET` | lambi random string | **recommended** — login cookie isi se sign hogi; na ho toh password se slow-derivation hota hai |

4. **Deploy** dabao. Jo `*.vercel.app` link mile, phone par kholo.
5. `APP_PASSWORD` set kiya hai toh player me **Settings → App password →
   Unlock** ek baar karna hoga (30 din yaad rahega).
6. Play dabao. Chale toh browser menu se **Add to Home Screen** — PWA install
   ho jayega, lock-screen controls ke saath.

### STREAM_MODE: redirect vs proxy

- **`redirect` (default, recommended):** `/api/stream` browser ko 12 ghante
  ke signed R2 URL par bhej deta hai; audio seedha R2 se stream hoti hai.
  Vercel bandwidth lagbhag zero, seek tez. Signed URL sirf tumhe dikhta hai
  aur 12 ghante me expire ho jata hai.
- **`proxy`:** audio Vercel function se hoke jaati hai, R2 URL kabhi nahi
  dikhta — lekin har ghante ki listening (~30 MB) Vercel bandwidth/function
  time me ginegi. Hobby plan par lambi listening me limit aa sakti hai.
  Safety ke liye har proxy response 4 MiB par capped hai (browser agla
  hissa khud maang leta hai), taaki ek open-ended request poori 603 MB
  book function se na kheench le.

### Signed URL aur CORS — do baatein

- `redirect` mode ka signed URL 12 ghante chalta hai aur jiske paas gaya
  wo utni der sun sakta hai (password gate ko bypass karke) — link/URL
  kisi ko bhejna mat. 12 ghante baad player khud ek baar stream refresh
  karke wahi position se resume kar deta hai.
- R2 bucket par **CORS set karne ki zaroorat nahi** hai: audio `<audio>`
  element se chalta hai, `fetch()` se nahi. CORS tabhi lagega jab kabhi
  JS se bytes padhne wala mode aaye.

## Costs (imaandaar hisaab)

- **R2:** 10 GB storage free (book 0.6 GB), egress free. Is use par $0 expected.
- **Vercel Hobby:** personal use ke liye free; function/bandwidth limits hain —
  `redirect` mode me audio Vercel se jaati hi nahi, isliye limit ka risk kam hai.
- **GitHub private repo:** free.

## Agar kuch atke

| Symptom | Wajah / fix |
|---|---|
| Play par 503 "R2 streaming is not configured" | Vercel env vars miss hain — Step 5.3 check karo, phir redeploy |
| 401 "Password required" | Settings me Unlock karo (APP_PASSWORD set hai) |
| 429 "Too many wrong attempts" | 10 galat password ke baad 15 min lock — sahi password yaad karke wait karo |
| 404 "Audio file not found" | Bucket me `book.mp3` naam galat hai ya upload adhoora — `rclone ls` se verify |
| Reading tab me sync nahi | `transcript.json` upload nahi hua, ya position pehle ghante se aage hai (sync abhi pehle ghante ka hi hai) |
| Seek slow | Pehli baar buffer hota hai; `redirect` mode me R2 se seedha aata hai, dusri baar tez hoga |
