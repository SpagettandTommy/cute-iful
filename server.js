// Cute-iful Cats — a cat photo rating site.
// People post their cats and rate them on a cute <-> beautiful spectrum.
// Cats that hold near a 50/50 split across 3+ ratings earn the Cute-iful crown.
//
// Storage: when DATABASE_URL (Postgres) and CLOUDINARY_URL are set, posts
// and photos live in those services and survive redeploys. Without them the
// app falls back to local files (data.json + uploads/) for local testing.

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
// Set ADMIN_KEY in your host's environment variables to protect post removal.
// If unset, removal is disabled.
const ADMIN_KEY = process.env.ADMIN_KEY || '';

const DATA_FILE = path.join(__dirname, 'data.json');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- persistent storage (optional) ----------
const USE_DB = Boolean(process.env.DATABASE_URL);
const USE_CLOUDINARY = Boolean(process.env.CLOUDINARY_URL);

let pool = null;
if (USE_DB) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  pool
    .query(
      `CREATE TABLE IF NOT EXISTS posts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        caption TEXT NOT NULL DEFAULT '',
        photo TEXT NOT NULL,
        photo_public_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        ratings JSONB NOT NULL DEFAULT '[]'::jsonb,
        reports INTEGER NOT NULL DEFAULT 0
      )`
    )
    .catch((err) => console.error('Database setup failed:', err.message));
  pool
    .query(
      `CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        post_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT 'Anonymous',
        text TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        reports INTEGER NOT NULL DEFAULT 0
      )`
    )
    .catch((err) => console.error('Comments table setup failed:', err.message));
  pool
    .query(
      `CREATE TABLE IF NOT EXISTS visits (
        id SERIAL PRIMARY KEY,
        day DATE NOT NULL,
        kind TEXT NOT NULL,
        post_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`
    )
    .catch((err) => console.error('Visits table setup failed:', err.message));
}

let cloudinary = null;
if (USE_CLOUDINARY) {
  cloudinary = require('cloudinary').v2; // reads CLOUDINARY_URL from env
}

// ---------- data layer ----------
function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { posts: [] };
  }
}
function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function rowToPost(row) {
  return {
    id: row.id,
    name: row.name,
    caption: row.caption,
    photo: row.photo,
    photoPublicId: row.photo_public_id,
    createdAt: new Date(row.created_at).toISOString(),
    ratings: Array.isArray(row.ratings) ? row.ratings : [],
    reports: row.reports || 0,
  };
}

async function listPosts() {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT * FROM posts ORDER BY created_at DESC');
    return rows.map(rowToPost);
  }
  return loadData().posts;
}

async function getPost(id) {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT * FROM posts WHERE id = $1', [id]);
    return rows.length ? rowToPost(rows[0]) : null;
  }
  return loadData().posts.find((p) => p.id === id) || null;
}

async function insertPost(post) {
  if (USE_DB) {
    await pool.query(
      `INSERT INTO posts (id, name, caption, photo, photo_public_id, created_at, ratings, reports)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        post.id,
        post.name,
        post.caption,
        post.photo,
        post.photoPublicId || null,
        post.createdAt,
        JSON.stringify(post.ratings),
        post.reports,
      ]
    );
    return;
  }
  const data = loadData();
  data.posts.push(post);
  saveData(data);
}

async function updatePost(post) {
  if (USE_DB) {
    await pool.query('UPDATE posts SET ratings = $2::jsonb, reports = $3 WHERE id = $1', [
      post.id,
      JSON.stringify(post.ratings),
      post.reports,
    ]);
    return;
  }
  const data = loadData();
  const idx = data.posts.findIndex((p) => p.id === post.id);
  if (idx !== -1) {
    data.posts[idx] = post;
    saveData(data);
  }
}

async function deletePost(post) {
  if (USE_DB) {
    await pool.query('DELETE FROM comments WHERE post_id = $1', [post.id]);
    await pool.query('DELETE FROM posts WHERE id = $1', [post.id]);
  } else {
    const data = loadData();
    data.posts = data.posts.filter((p) => p.id !== post.id);
    data.comments = (data.comments || []).filter((c) => c.postId !== post.id);
    saveData(data);
    if (post.photo && post.photo.startsWith('/uploads/')) {
      fs.unlink(path.join(UPLOAD_DIR, path.basename(post.photo)), () => {});
    }
  }
  if (USE_CLOUDINARY && post.photoPublicId) {
    cloudinary.uploader.destroy(post.photoPublicId).catch(() => {});
  }
}

// ---------- comments ----------
function rowToComment(row) {
  return {
    id: row.id,
    postId: row.post_id,
    name: row.name,
    text: row.text,
    createdAt: new Date(row.created_at).toISOString(),
    reports: row.reports || 0,
  };
}

async function listComments(postId) {
  if (USE_DB) {
    const { rows } = await pool.query(
      'SELECT * FROM comments WHERE post_id = $1 ORDER BY created_at ASC',
      [postId]
    );
    return rows.map(rowToComment);
  }
  return (loadData().comments || []).filter((c) => c.postId === postId);
}

async function commentCounts() {
  if (USE_DB) {
    const { rows } = await pool.query(
      'SELECT post_id, COUNT(*)::int AS n FROM comments WHERE reports < 3 GROUP BY post_id'
    );
    return Object.fromEntries(rows.map((r) => [r.post_id, r.n]));
  }
  const counts = {};
  for (const c of loadData().comments || []) {
    if ((c.reports || 0) < 3) counts[c.postId] = (counts[c.postId] || 0) + 1;
  }
  return counts;
}

async function insertComment(comment) {
  if (USE_DB) {
    await pool.query(
      `INSERT INTO comments (id, post_id, name, text, created_at, reports)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [comment.id, comment.postId, comment.name, comment.text, comment.createdAt, comment.reports]
    );
    return;
  }
  const data = loadData();
  data.comments = data.comments || [];
  data.comments.push(comment);
  saveData(data);
}

async function getComment(id) {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT * FROM comments WHERE id = $1', [id]);
    return rows.length ? rowToComment(rows[0]) : null;
  }
  return (loadData().comments || []).find((c) => c.id === id) || null;
}

async function updateComment(comment) {
  if (USE_DB) {
    await pool.query('UPDATE comments SET reports = $2 WHERE id = $1', [
      comment.id,
      comment.reports,
    ]);
    return;
  }
  const data = loadData();
  const idx = (data.comments || []).findIndex((c) => c.id === comment.id);
  if (idx !== -1) data.comments[idx] = comment;
  saveData(data);
}

async function deleteComment(comment) {
  if (USE_DB) {
    await pool.query('DELETE FROM comments WHERE id = $1', [comment.id]);
  } else {
    const data = loadData();
    data.comments = (data.comments || []).filter((c) => c.id !== comment.id);
    saveData(data);
  }
}

// ---------- visits ----------
// Traffic counter: one counted site visit per visitor per day (the vc_day
// cookie holds the UTC date already counted), plus one view per cat card
// actually seen (once per page load per cat). Admin visits are not counted.
async function recordVisit(visit) {
  if (USE_DB) {
    await pool.query('INSERT INTO visits (day, kind, post_id) VALUES ($1, $2, $3)', [
      visit.day,
      visit.kind,
      visit.postId || null,
    ]);
    return;
  }
  const data = loadData();
  data.visits = data.visits || [];
  data.visits.push({ ...visit, createdAt: new Date().toISOString() });
  saveData(data);
}

async function listVisits() {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT day, kind, post_id FROM visits');
    return rows.map((r) => ({
      day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10),
      kind: r.kind,
      postId: r.post_id,
    }));
  }
  return (loadData().visits || []).map((v) => ({ day: v.day, kind: v.kind, postId: v.postId }));
}

// Slider scale: 0 = fully cute, 100 = fully beautiful. 50 = perfect balance.
function summarize(post) {
  const ratings = post.ratings || [];
  const count = ratings.length;
  const avg = count ? ratings.reduce((a, b) => a + b, 0) / count : null;
  const balance = avg === null ? null : Math.round(100 - Math.abs(avg - 50) * 2);
  const isCuteiful = count >= 3 && balance !== null && balance >= 80;
  return {
    id: post.id,
    name: post.name,
    caption: post.caption,
    photo: post.photo,
    createdAt: post.createdAt,
    ratingCount: count,
    avg: avg === null ? null : Math.round(avg * 10) / 10,
    balance,
    isCuteiful,
    reports: post.reports || 0,
  };
}

// ---------- uploads ----------
const upload = multer({
  storage: USE_CLOUDINARY
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: UPLOAD_DIR,
        filename: (req, file, cb) => {
          const ext = path.extname(file.originalname).toLowerCase();
          cb(null, crypto.randomUUID() + ext);
        },
      }),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8 MB
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only image files (JPG, PNG, WebP, GIF) are allowed.'));
  },
});

function uploadToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'cuteifulcats', resource_type: 'image' },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

app.use(express.json());
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- API ----------

// List posts (newest first). Posts with 3+ reports are hidden pending review.
app.get('/api/posts', async (req, res) => {
  try {
    const counts = await commentCounts();
    const posts = (await listPosts())
      .filter((p) => (p.reports || 0) < 3)
      .map(summarize)
      .map((p) => ({ ...p, commentCount: counts[p.id] || 0 }))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ posts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong loading posts.' });
  }
});

// Leaderboard: top 5 by balance score (needs at least 3 ratings).
app.get('/api/leaderboard', async (req, res) => {
  try {
    const board = (await listPosts())
      .filter((p) => (p.reports || 0) < 3)
      .map(summarize)
      .filter((p) => p.ratingCount >= 3 && p.balance !== null)
      .sort((a, b) => b.balance - a.balance)
      .slice(0, 5);
    res.json({ board });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong loading the board.' });
  }
});

// Record a site visit (once per visitor per day) or a cat view (once per
// page load per cat). Admin visits are not counted.
app.post('/api/visit', async (req, res) => {
  try {
    if (ADMIN_KEY && req.get('x-admin-key') === ADMIN_KEY) {
      return res.json({ ok: true, counted: false });
    }
    const today = new Date().toISOString().slice(0, 10);
    const postId = (req.body && req.body.postId) || null;
    if (!postId) {
      const seen = (req.headers.cookie || '')
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith('vc_day='));
      if (seen && seen.slice('vc_day='.length) === today) {
        return res.json({ ok: true, counted: false });
      }
      res.cookie('vc_day', today, { maxAge: 24 * 60 * 60 * 1000, sameSite: 'lax', path: '/' });
    }
    await recordVisit({ day: today, kind: postId ? 'view' : 'visit', postId });
    res.json({ ok: true, counted: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong recording the visit.' });
  }
});

// Create a post. The poster confirms the photo is their cat (or they have
// the owner's permission) and that it is safe for all ages.
app.post('/api/posts', upload.single('photo'), async (req, res) => {
  const cleanup = () => {
    if (req.file && req.file.path) fs.unlink(req.file.path, () => {});
  };
  try {
    const { name, caption, rating, confirmSelf, confirmAdult } = req.body;
    if (!req.file) return res.status(400).json({ error: 'Please choose a photo.' });
    if (!name || !name.trim()) {
      cleanup();
      return res.status(400).json({ error: 'Please add a display name.' });
    }
    if (confirmSelf !== 'true') {
      cleanup();
      return res.status(400).json({ error: 'You can only post a cat you have permission to share.' });
    }
    if (confirmAdult !== 'true') {
      cleanup();
      return res.status(400).json({ error: 'Please confirm this photo is safe for all ages.' });
    }
    let photo;
    let photoPublicId = null;
    if (USE_CLOUDINARY) {
      const result = await uploadToCloudinary(req.file.buffer);
      photo = result.secure_url;
      photoPublicId = result.public_id;
    } else {
      photo = '/uploads/' + req.file.filename;
    }
    const opening = Number(rating);
    const post = {
      id: crypto.randomUUID(),
      name: name.trim().slice(0, 40),
      caption: (caption || '').trim().slice(0, 200),
      photo,
      photoPublicId,
      createdAt: new Date().toISOString(),
      ratings: Number.isFinite(opening) ? [Math.min(100, Math.max(0, opening))] : [],
      reports: 0,
    };
    await insertPost(post);
    // The poster's opening rating is their one rating for this cat.
    if (post.ratings.length) {
      res.cookie(`rated_${post.id}`, String(post.ratings[0]), RATED_COOKIE);
    }
    res.status(201).json({ post: summarize(post) });
  } catch (err) {
    cleanup();
    console.error(err);
    res.status(500).json({ error: 'Something went wrong posting your cat.' });
  }
});

// One rating per visitor per post, tracked with a cookie (no accounts).
// The cookie stores the visitor's last rating value for that post, so
// re-rating replaces their old rating instead of adding another one.
// Honest limit: it stops repeat ratings from the same browser. Someone
// who clears cookies or switches browsers can rate again — without user
// accounts there is no stronger check.
function readRatedCookie(req, postId) {
  const header = req.headers.cookie || '';
  const prefix = `rated_${postId}=`;
  for (const part of header.split(';')) {
    const c = part.trim();
    if (c.startsWith(prefix)) {
      const v = Number(c.slice(prefix.length));
      return Number.isFinite(v) ? v : null;
    }
  }
  return null;
}

const RATED_COOKIE = { maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: 'lax', path: '/' };

// Rate a post on the cute <-> beautiful spectrum (0-100).
app.post('/api/posts/:id/rate', async (req, res) => {
  try {
    const rating = Number(req.body.rating);
    if (!Number.isFinite(rating) || rating < 0 || rating > 100) {
      return res.status(400).json({ error: 'Rating must be between 0 and 100.' });
    }
    const post = await getPost(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found.' });
    const value = Math.round(rating);
    const previous = readRatedCookie(req, post.id);
    if (previous !== null) {
      // Already rated: replace their old rating, don't add a second one.
      const idx = post.ratings.indexOf(previous);
      if (idx !== -1) post.ratings[idx] = value;
      else post.ratings.push(value);
    } else {
      post.ratings.push(value);
    }
    await updatePost(post);
    res.cookie(`rated_${post.id}`, String(value), RATED_COOKIE);
    res.json({ post: summarize(post), updated: previous !== null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong saving your rating.' });
  }
});

// Report a post. Three reports hide it until the admin reviews it.
app.post('/api/posts/:id/report', async (req, res) => {
  try {
    const post = await getPost(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found.' });
    post.reports = (post.reports || 0) + 1;
    await updatePost(post);
    res.json({ ok: true, reports: post.reports });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong saving your report.' });
  }
});

// ---------- comments ----------

// List a post's comments (oldest first). Comments with 3+ reports are hidden.
app.get('/api/posts/:id/comments', async (req, res) => {
  try {
    const post = await getPost(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found.' });
    const comments = (await listComments(post.id)).filter((c) => (c.reports || 0) < 3);
    res.json({ comments });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong loading comments.' });
  }
});

// Add a comment to a post. Name is optional (defaults to Anonymous).
app.post('/api/posts/:id/comments', async (req, res) => {
  try {
    const post = await getPost(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found.' });
    const text = (req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Write something first.' });
    if (text.length > 300) {
      return res.status(400).json({ error: 'Comments are limited to 300 characters.' });
    }
    const name = (req.body.name || '').trim().slice(0, 40) || 'Anonymous';
    const comment = {
      id: crypto.randomUUID(),
      postId: post.id,
      name,
      text,
      createdAt: new Date().toISOString(),
      reports: 0,
    };
    await insertComment(comment);
    res.status(201).json({ comment });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong saving your comment.' });
  }
});

// Report a comment. Three reports hide it until the admin reviews it.
app.post('/api/comments/:id/report', async (req, res) => {
  try {
    const comment = await getComment(req.params.id);
    if (!comment) return res.status(404).json({ error: 'Comment not found.' });
    comment.reports = (comment.reports || 0) + 1;
    await updateComment(comment);
    res.json({ ok: true, reports: comment.reports });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong saving your report.' });
  }
});

// Admin: remove a comment. Requires the x-admin-key header to match ADMIN_KEY.
app.delete('/api/comments/:id', async (req, res) => {
  try {
    if (!ADMIN_KEY || req.get('x-admin-key') !== ADMIN_KEY) {
      return res.status(403).json({ error: 'Admin key required.' });
    }
    const comment = await getComment(req.params.id);
    if (!comment) return res.status(404).json({ error: 'Comment not found.' });
    await deleteComment(comment);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong removing that comment.' });
  }
});

// Admin: remove a post. Requires the x-admin-key header to match ADMIN_KEY.
app.delete('/api/posts/:id', async (req, res) => {
  try {
    if (!ADMIN_KEY || req.get('x-admin-key') !== ADMIN_KEY) {
      return res.status(403).json({ error: 'Admin key required.' });
    }
    const post = await getPost(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found.' });
    await deletePost(post);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong removing that post.' });
  }
});

// Admin: see hidden (reported) posts.
app.get('/api/admin/hidden', async (req, res) => {
  try {
    if (!ADMIN_KEY || req.get('x-admin-key') !== ADMIN_KEY) {
      return res.status(403).json({ error: 'Admin key required.' });
    }
    const posts = (await listPosts()).filter((p) => (p.reports || 0) >= 3).map(summarize);
    res.json({ posts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong loading hidden posts.' });
  }
});

// Admin: traffic stats — total visits, visits by day (last 30 days),
// today's visits, and the most-viewed cats.
app.get('/api/admin/stats', async (req, res) => {
  try {
    if (!ADMIN_KEY || req.get('x-admin-key') !== ADMIN_KEY) {
      return res.status(403).json({ error: 'Admin key required.' });
    }
    const visits = await listVisits();
    const siteVisits = visits.filter((v) => v.kind === 'visit');
    const today = new Date().toISOString().slice(0, 10);
    const byDayMap = {};
    for (const v of siteVisits) byDayMap[v.day] = (byDayMap[v.day] || 0) + 1;
    const byDay = Object.entries(byDayMap)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .slice(-30)
      .map(([day, count]) => ({ day, count }));
    const viewMap = {};
    for (const v of visits) {
      if (v.kind === 'view' && v.postId) viewMap[v.postId] = (viewMap[v.postId] || 0) + 1;
    }
    const posts = await listPosts();
    const topPosts = Object.entries(viewMap)
      .map(([id, views]) => {
        const p = posts.find((x) => x.id === id);
        return p ? { id, name: p.name, photo: p.photo, views } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.views - a.views)
      .slice(0, 5);
    res.json({
      total: siteVisits.length,
      today: byDayMap[today] || 0,
      byDay,
      topPosts,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong loading traffic stats.' });
  }
});

// Multer / upload errors
app.use((err, req, res, next) => {
  if (err) return res.status(400).json({ error: err.message });
  next();
});

app.listen(PORT, () => {
  console.log(`Cute-iful Cats is running on port ${PORT}`);
  console.log(`Storage: database=${USE_DB ? 'Postgres' : 'local file'}, photos=${USE_CLOUDINARY ? 'Cloudinary' : 'local disk'}`);
});
