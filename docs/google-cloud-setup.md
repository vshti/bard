# Bard: Google Cloud setup (bring your own key)

Bard has no shared Google key. Each person creates their own free Google Cloud project and OAuth client, once. It takes about 10 minutes. Nobody else, including the Bard developers, can use your key or see your Drive.

> The Google Cloud Console is reorganized from time to time. Menu names below follow the current console, with older names in brackets.

## 1. Create a project
1. Go to https://console.cloud.google.com/ and sign in with the Google account whose Drive holds your audiobooks.
2. In the project picker at the top, choose **New project**. Name it `Bard`, then **Create**. Make sure it's selected.

## 2. Enable the Google Drive API
1. Go to **APIs & Services → Library**.
2. Search for **Google Drive API**, open it, and click **Enable**.

## 3. Configure the consent screen (Google Auth Platform)
1. Go to **APIs & Services → OAuth consent screen** (newer consoles: **Google Auth Platform → Branding / Audience / Data access**).
2. **App name:** `Bard`. **User support email** and **developer contact:** your own email.
3. **Audience / User type:** **External**.
4. **Data access / Scopes:** add these two:
   - `https://www.googleapis.com/auth/drive.readonly` ("See and download all your Google Drive files"). Bard can read but never change your files.
   - `https://www.googleapis.com/auth/drive.appdata` ("See, create, and delete its own configuration data"). This hidden folder holds your progress, bookmarks, settings, book edits and covers.

   Only if you want to add books to Drive from Bard, add this one too. Bard asks for it the first time you add a book:
   - `https://www.googleapis.com/auth/drive.file` ("See, edit, create, and delete only the specific Google Drive files you use with this app"). Bard can add new files, and change or delete those it added. It can't change or delete any of your other files.
5. **Publishing status: click "Publish app" to set it to "In production".** This is important. In "Testing" mode, Google signs you out every 7 days.
   - Google shows a notice that the app needs verification. You can ignore it: verification is only required for apps used by other people, and you are the only user of your project.

## 4. Create the OAuth client(s)

Go to **APIs & Services → Credentials** (newer: **Google Auth Platform → Clients**) → **Create credentials → OAuth client ID**. Create only the ones you need:

### a) Desktop client: for the Windows app and the Android app
- **Application type:** **Desktop app**, also for Android. **Name:** `Bard desktop`. One key does for all your Windows and Android devices.
- Copy the **Client ID** and **Client secret** now: Google shows the secret only once. Google treats desktop secrets as not confidential, which is normal.
- Lost the secret? Once Bard is connected on one device, it can copy the key for the next one: **Settings → Accounts → Copy key**. Or open the client at Google and click **Add secret**.

### b) Web client: for iPad/iPhone and browsers
- **Application type:** **Web application**. **Name:** `Bard web`.
- **Authorized JavaScript origins:** the site you open Bard from. Default: `https://<github-user>.github.io` (the Bard release site's origin, or your own if you self-host). For local development also add `http://localhost:5173`.
- **Authorized redirect URIs:** the exact app address with a trailing slash. Default: `https://<github-user>.github.io/bard/`. For development: `http://localhost:5173/`.
- Copy the **Client ID** and **Client secret**.

## 5. Connect Bard
1. Open Bard. On first run it asks for a Client ID and Client secret. Paste the pair that matches the platform: desktop for Windows and Android, web for iPad and browsers. You can paste both at once into the first field.
2. Click **Sign in with Google**. You'll see **"Google hasn't verified this app."** This is expected for your own project. Click **Advanced → Go to Bard (unsafe)**, then allow both permissions.
3. Pick your Audiobooks folder. Bard scans it, and you're done. Other devices pick up your progress automatically once they're signed in to the same Google account.

## Troubleshooting
| Symptom | Fix |
|---|---|
| Signed out every week | The consent screen is still in **Testing**. Publish it (step 3.5), then sign in again. |
| Used Bard for Android before 2027 | It signed in without a key of your own. Bard goes on like that until you add one: **Settings → Accounts → Google key**. Books, places and downloads stay. Take a key from the **same Google project** as before, or your places would not come along. |
| `redirect_uri_mismatch` | On Windows and Android: the key isn't of the type **Desktop app** (step 4a). In a browser: the redirect URI in step 4b must match the address bar exactly, including the trailing `/`. |
| `access_denied` / "app blocked" | Make sure you signed in with the same Google account that owns the project. |
| "Sign in again" banner on iPad | Safari sometimes discards stored sign-ins. Tap it and sign in again; your progress is safe in Drive. |
| Revoke access | Visit https://myaccount.google.com/permissions → Bard → Remove access. |
