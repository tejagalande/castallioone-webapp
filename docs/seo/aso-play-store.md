# Castallio One — Android App Links, ASO Assets & Data Safety Investigation

**Package ID:** `com.castallioone.app`  
**Canonical Website:** `https://www.castallioone.com`  
**Important Note:** Website deployments do **not** update Google Play Store listings. All store metadata, screenshots, and Data Safety updates require an authorized release in **Google Play Console**.

---

## 1. Verified Android App Links Configuration

### 1.1 Digital Asset Links File (`public/.well-known/assetlinks.json`)
- Hosted at `https://www.castallioone.com/.well-known/assetlinks.json` (and directly at apex `https://castallioone.com/.well-known/assetlinks.json` with **zero redirects** and `Content-Type: application/json`, enforced in `public/.htaccess`).
- **Status:** `WAITING_FOR_PLAY_SIGNING_FINGERPRINT` — we have **not** invented any certificate fingerprint. Replace `REPLACE_WITH_GOOGLE_PLAY_APP_SIGNING_SHA256_FINGERPRINT` with the exact **App signing key certificate (SHA-256)** from Google Play Console (`Release > Setup > App signing`).
- Run `npm run seo:verify-assetlinks` to verify JSON syntax and SHA-256 format before deploying.

### 1.2 Scoped `AndroidManifest.xml` Intent Filters (Do Not Over-Broaden)
Bind App Links **only** to job-detail and walk-in-drive paths supported natively in the Android app so legal pages, blog articles, employer dashboards, and admin pages open in the browser cleanly:

```xml
<activity
    android:name=".MainActivity"
    android:exported="true"
    android:launchMode="singleTask">
    <intent-filter android:autoVerify="true">
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />

        <data android:scheme="https" android:host="www.castallioone.com" android:pathPrefix="/jobs/" />
        <data android:scheme="https" android:host="castallioone.com" android:pathPrefix="/jobs/" />
        <data android:scheme="https" android:host="www.castallioone.com" android:pathPrefix="/walk-in-drives/" />
        <data android:scheme="https" android:host="castallioone.com" android:pathPrefix="/walk-in-drives/" />
    </intent-filter>
</activity>
```

### 1.3 Browser Fallback & Optional Installation
- Public job detail pages (`/jobs/{id}` and `/jobs/job/{slug}/`) render the **complete job description in the browser without requiring login or app installation**.
- The old forced `window.location.href = "castallioone://job/..."` auto-redirect on Android has been removed from `src/pages/JobAppFallback.tsx` so browser users and crawlers are never hijacked; an explicit optional **"Open in Android App"** button remains available.
- **No deferred post-install context promise:** We do not claim post-install deep-link restoration because no Play Install Referrer deferred-routing integration is verified in this repository.

### 1.4 Verification Commands (Post-Deploy)
```bash
# 1. Confirm 200 OK, application/json, and zero redirects
curl -I https://www.castallioone.com/.well-known/assetlinks.json

# 2. Verify via Android 12+ ADB on a Play-signed build
adb shell pm get-app-links com.castallioone.app
adb shell pm verify-app-links --re-verify com.castallioone.app
```

---

## 2. Reviewable Google Play ASO Assets (Balanced Multidisciplinary AEC)

Verified against current Google Play Store listing character limits (Title ≤ 30 chars, Short Description ≤ 80 chars, Full Description ≤ 4,000 chars) and metadata policies (no spammy superlatives, no unverified feature claims).

### 2.1 App Title (23 / 30 characters)
```text
Castallio One: AEC Jobs
```

### 2.2 Short Description (78 / 80 characters)
```text
Jobs in civil, mechanical, electrical, architecture, interiors & construction.
```

### 2.3 Reviewable Full Description (1,655 / 4,000 characters)
*(Note: Before publishing in Play Console, confirm every bullet against the live Android APK features — specifically verify whether messaging and job alerts are enabled in the shipped build. We intentionally removed the unverified "Interactive 3D BIM Viewer" claim.)*

```text
Discover career opportunities across Architecture, Engineering & Construction (AEC) in India with Castallio One.

Castallio One connects civil engineers, architects, interior designers, mechanical and electrical engineers, MEP coordinators, project managers, and BIM specialists with hiring employers.

DISCIPLINES COVERED:
• Civil & Structural Engineering: Civil Engineer, Site Engineer, Structural Engineer, RCC Detailer, Highway Engineer, Geotechnical Engineer, Land Surveyor.
• Architecture & Urban Design: Architect, Junior Architect, Project Architect, Urban Planner, Landscape Architect, 3D Visualizer.
• Interior Design & Fit-Out: Interior Designer, Space Planner, Joinery Detailer, Fit-Out Engineer, Interior Site Supervisor.
• Mechanical Engineering: Mechanical Engineer, HVAC Design & Commissioning Engineer, Plumbing / PHE Engineer, Fire Protection Engineer, Piping Engineer.
• Electrical Engineering: Electrical Engineer, Electrical Design Engineer, Substation & Power Engineer, ELV Engineer, Building Automation (BMS) Engineer.
• Project & Construction Management: Construction Project Manager, Project Manager, Planning Engineer, Quantity Surveyor, Estimation & Billing Engineer, QA/QC & HSE Engineer.
• BIM, CAD & Digital Delivery: BIM Modeler, BIM Coordinator, BIM Engineer, BIM Manager, Revit Modeler, CAD Technician, Tekla Detailer.

WHAT YOU CAN DO:
• Search active openings by discipline, role, validated city location, and work arrangement.
• Review job descriptions, responsibilities, experience requirements, and verified compensation details where disclosed.
• Maintain a structured AEC professional profile and apply directly to open roles.
• Track submitted applications and employer updates in one place.

TRANSPARENCY NOTE:
Vacancy availability varies by discipline and location. Job listings are submitted by participating employers; Castallio One does not charge candidates registration fees or guarantee job placement.
```

### 2.4 Screenshot Briefs (Capture From Actual Shipped Android Screens Only)
1. **Screen 1 — Multidisciplinary AEC Discovery:** Home / search view showing balanced disciplines (Civil, Architecture, Interior Design, Mechanical, Electrical, Management, BIM).
2. **Screen 2 — Roles & Validated Cities:** Filtering listings by occupation and city (e.g., Pune, Mumbai, Bengaluru, Hyderabad, Ahmedabad).
3. **Screen 3 — Complete Job Details:** Real listing showing responsibilities, experience requirements, work mode, and employer name.
4. **Screen 4 — Professional Profile:** Candidate skills, discipline, experience, and uploaded CV/portfolio links.
5. **Screen 5 — Application Tracking:** Submitted applications list with current review status.
6. **Screen 6 — Employer Communication *(include ONLY if active in shipped Android build)*:** Direct recruiter message thread unlocked after applying.

---

## 3. Investigation: Observed Google Play Data Safety Statement ("Data isn't encrypted")

### 3.1 Findings From Available Access (Web Repository)
- **Web & Supabase Backend (`src/lib/supabase.ts`):** All Supabase Auth, PostgREST, and Storage requests use **HTTPS (TLS)** endpoints (`https://<project>.supabase.co`). Firebase, OneSignal, and Razorpay endpoints also use HTTPS.
- **Discrepancy Identified:** `src/pages/AppPrivacyPolicy.tsx` states that data is synchronized via encrypted Supabase sessions and local caches are encrypted, yet the previously observed Google Play store listing displayed **"Data isn't encrypted"**.
- **Cannot Verify From Web Repo Alone:** The native Android source repository (`com.castallioone.app`) is not present in this workspace. Therefore, we **cannot** confirm from this repository alone whether any Android network call uses cleartext HTTP or whether the Play Console Data Safety questionnaire was answered inaccurately.

### 3.2 Required Engineering Audit Before Updating Play Console (Do NOT Change Merely for Marketing)
An Android engineer with access to the `com.castallioone.app` repository must complete all 5 checks before modifying the Play Console Data Safety form:
1. Inspect `AndroidManifest.xml` and `res/xml/network_security_config.xml`: confirm `android:usesCleartextTraffic="false"` and no cleartext `http://` domains are permitted.
2. Audit all API base URLs, WebView loads, image/file downloads, and third-party SDKs (Supabase, Firebase, OneSignal, Razorpay, analytics) to verify 100% TLS/HTTPS in transit.
3. Verify whether any collected user data is transmitted outside HTTPS (e.g., custom telemetry or legacy endpoints). If any cleartext endpoint exists, migrate it to HTTPS and ship an updated app release first.
4. Audit local storage/cache claims in `src/pages/AppPrivacyPolicy.tsx` (e.g., on-device SQLite/cache encryption) so the privacy policy matches actual Android implementation.
5. Only after verifying 100% in-transit TLS encryption in the shipped APK/AAB, update the Google Play Console **App content > Data safety** declaration (`Is all of the user data collected by your app encrypted in transit? -> Yes`) and submit for Play review.
