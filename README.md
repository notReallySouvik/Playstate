# PLAYSTATE

**Player:** Anno Un  
**Username:** @Asgardian476  
**Tagline:** Rise above, Go Beyond.

A dark, responsive gaming-library showcase with four shelves: Currently Playing, Next on List, Completed and On Hold.

The starter library contains only the six requested titles:
- Currently playing: God of War Ragnarök, Control, Elden Ring
- Completed: Elden Ring Nightreign, Prototype, Prototype 2

## How library storage works

PLAYSTATE uses **one JSON file in this same GitHub repository**: `data/library.json`. There is no database and no Supabase.

- Every visitor loads the public library from `/api/library`.
- When the owner unlocks editing, changes are sent to the serverless API.
- The API uses a private GitHub token to update `data/library.json` through GitHub's Contents API.
- GitHub keeps the history of every JSON update, so previous versions can be restored.
- The token and edit key stay in Vercel environment variables, never in browser code.
- The library JSON should remain small (under 900 KB).

The GitHub repository can be public or private. If it is private, the website API still reads the file using the server-side token. The public website exposes the library contents by design, but never exposes the token.

## 1. Put the project on GitHub

1. Extract the ZIP.
2. Create a GitHub repository named `playstate`.
3. Upload the **contents** of this folder to the repository root. `index.html`, `vercel.json`, `package.json`, `api/`, `lib/` and `data/` must be in the expected locations. Do not upload a nested `playstate/playstate` folder.
4. Commit and push. The included `data/library.json` already contains your profile and six starter games.
5. Do not upload `.env` or put any secrets in source files. `.gitignore` excludes `.env` files.

## 2. Create a GitHub fine-grained token

1. Open [GitHub fine-grained personal access tokens](https://github.com/settings/personal-access-tokens/new).
2. Give it a name such as `PLAYSTATE Vercel JSON writer`.
3. Set **Resource owner** to the account or organization that owns the `playstate` repository.
4. Under **Repository access**, select **Only select repositories**, then select `playstate`.
5. Under **Repository permissions**, set **Contents** to **Read and write**. No other repository permissions are needed.
6. Generate the token and copy it. GitHub only shows the full token once.

Treat this token like a password. It must only be added to Vercel, never to GitHub source files or the frontend.

## 3. Deploy to Vercel

1. Sign in at [Vercel](https://vercel.com/).
2. Choose **Add New → Project** and import the `playstate` GitHub repository.
3. Framework Preset: **Other**.
4. Root Directory: `./`.
5. Build Command: leave empty / override disabled.
6. Output Directory: leave empty / default.
7. Click **Deploy**.

Vercel serves `index.html` as a static site and runs the files in `api/` as Node.js serverless functions in Mumbai (`bom1`). No database and no npm dependencies are required.

## 4. Add Vercel environment variables

In **Vercel → Project → Settings → Environment Variables**, add:

| Variable | Value |
|---|---|
| `GITHUB_TOKEN` | The fine-grained GitHub token created above |
| `GITHUB_OWNER` | Your GitHub username or organization name |
| `GITHUB_REPO` | `playstate` |
| `GITHUB_BRANCH` | `main` |
| `GITHUB_LIBRARY_PATH` | `data/library.json` |
| `PLAYSTATE_EDIT_KEY` | A long, private password that only you know |

Select Production (and Preview/Development if you want those environments to work too). Save the variables, then redeploy the latest deployment.

**Important:** `PLAYSTATE_EDIT_KEY` is the password you will enter in the website's Settings panel to unlock editing. It is separate from your GitHub token. Do not reuse your GitHub password or token as the edit key.

For a strong edit key, generate a long random value with a password manager. Keep it somewhere safe. Anyone who knows this key can edit the public library.

## 5. Edit your library

1. Open your deployed PLAYSTATE website.
2. Open **Settings**.
3. Enter your `PLAYSTATE_EDIT_KEY` and select **Unlock editing**.
4. Add games, change shelves, edit descriptions or reviews, and make other changes as usual.
5. After a change, PLAYSTATE automatically commits the updated `data/library.json` file to GitHub.
6. Visitors see the updated library after refreshing the page.

Editing stays unlocked for the current browser tab/session. Close the tab or browser session and you will need to enter the key again.

The API checks the file's GitHub SHA before each write. This prevents a stale browser from silently overwriting a newer version. If another edit has happened elsewhere, reload the shared library before trying again.

### Note about Vercel deployments

Because the JSON file is in the same GitHub repository and branch as the website, each library save creates a GitHub commit and may trigger a Vercel deployment. The site itself does not need rebuilding for a JSON-only change, but the default Git integration may still start a deployment. If that becomes noisy, move the data file to a dedicated branch in the same repository and configure Vercel's Ignored Build Step to skip that branch. The current setup favours simplicity.

## 6. Optional IGDB completion-time estimates

IGDB uses Twitch application credentials. Create an app at [Twitch Developer Console](https://dev.twitch.tv/console/apps):

1. Register an application called `PLAYSTATE`.
2. OAuth Redirect URL: `http://localhost`.
3. Client Type: **Confidential**.
4. Copy the Client ID and generate a Client Secret.

Add these optional variables in Vercel:

- `IGDB_CLIENT_ID`
- `IGDB_CLIENT_SECRET`

Redeploy after adding them. PLAYSTATE displays community-submitted rushed, normal and completionist estimates when available. Missing estimates remain blank rather than being guessed. IGDB time estimates are independent of personal hours played.

## 7. Test the deployment

Replace `YOUR-SITE.vercel.app` with your Vercel URL:

- Website: `https://YOUR-SITE.vercel.app/`
- Health: `https://YOUR-SITE.vercel.app/api/health`
- Shared JSON: `https://YOUR-SITE.vercel.app/api/library`
- Steam search: `https://YOUR-SITE.vercel.app/api/steam/search?q=alan%20wake&page=0`
- IGDB time lookup: `https://YOUR-SITE.vercel.app/api/igdb/time?q=elden%20ring`

The health response should show `jsonStorageConfigured: true` once GitHub variables are set. The library endpoint should return your profile and games, plus a `sha` value used for safe updates.

## Local development

Requires Node.js 18 or newer. Copy `.env.example` to `.env`, fill in the values, and run:

```bash
npm start
```

Open `http://localhost:5174`. To test Vercel functions locally, install the Vercel CLI and run:

```bash
npm install --global vercel
vercel dev
```

## Game discovery and metadata

Search uses Steam's paginated Store search endpoint (50 results per page). Steam supplies store descriptions, artwork, genres and review summaries where available. Games without a Steam listing can be added manually, including Epic, PlayStation, Xbox and unreleased titles.

## Security and operational notes

- `GITHUB_TOKEN`, `PLAYSTATE_EDIT_KEY` and IGDB credentials are server-only environment variables.
- The GitHub token should be fine-grained and restricted to this repository with Contents read/write permission only.
- The website intentionally publishes the game library, profile name, username and tagline.
- GitHub provides commit history and rollback for `data/library.json`.
- Concurrent edits are protected by SHA checking; on a conflict, reload the latest library before saving.
- Export/import remains available as an extra backup, but GitHub is the source of truth once connected.
