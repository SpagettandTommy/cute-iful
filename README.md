# Cute-iful

Cute meets beautiful. People post their **own** photos, everyone rates them on a
cute ↔ beautiful spectrum, and the photos that hold near a 50/50 split across
at least 3 ratings earn the gold **Cute-iful** crown. The top five by balance
score sit on **The Cute-iful Board**.

Built-in rules:
- Posters must confirm the photo is of themselves — nobody else's pictures.
- Posters must confirm they are 18 or older.
- Anyone can report a photo; 3 reports hide it until the admin reviews it.
- The admin (you) can remove any post with a secret admin key.

## Run it on your own computer (to try it out)

You need Node.js 18 or newer (free from nodejs.org).

```
npm install
ADMIN_KEY=pick-a-secret-password npm start
```

Then open http://localhost:3000 in your browser.

## Put it on the internet for free

The simplest free home for this is **Render** (render.com):

1. Create a free Render account.
2. Put this folder in a free GitHub repository (github.com), or use Render's
   "deploy from a zip" option if offered.
3. On Render: **New → Web Service**, connect the repository.
4. Settings: Build command `npm install`, Start command `npm start`.
5. Under **Environment**, add a variable: `ADMIN_KEY` = a secret password
   only you know. (This is how you remove posts. Never share it.)
6. Deploy. Render gives you a public web address like
   `cute-iful.onrender.com` — that link works on any phone or computer.

Free-tier notes (honest ones):
- The free service "sleeps" when nobody visits for a while, so the first
  visit after a quiet spell takes ~30 seconds to wake up.
- The free tier's disk is temporary: if the service restarts or you redeploy,
  posted photos and ratings can be lost. Fine for getting started; if the
  site takes off, Render's paid disk (a few dollars a month) or moving the
  data to a free database fixes this.
- Your own domain name (like cute-iful.com) is optional and costs roughly
  $15–20 CAD/year from any registrar. The free Render address works without one.

## Moderation (your admin tools)

- **Report button** on every post: 3 reports auto-hide a photo.
- **See hidden posts:** visit `/api/admin/hidden` with your admin key:
  `curl -H "x-admin-key: YOUR_KEY" https://your-site/api/admin/hidden`
- **Remove a post:** `curl -X DELETE -H "x-admin-key: YOUR_KEY" https://your-site/api/posts/POST_ID`

Check the site regularly once it's public — a photo site needs a human
keeping an eye on it, especially at the start.

## What's in here

- `server.js` — the whole backend (posts, ratings, leaderboard, reports, admin).
- `index.html` — the website itself (design, upload form, feed, board).
- `data.json` — where posts and ratings are stored (starts empty).
- `uploads/` — where posted photos live.
- `package.json` — the two libraries it needs (express, multer).

## Ideas for later (not built yet)

- User accounts so people can only rate once per photo.
- Automatic photo screening for inappropriate images.
- A daily "Cute-iful of the Day" winner.
- Sharing buttons so posters can send their photo to friends for ratings.
