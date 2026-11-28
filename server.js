// Cute-iful — a self-posted photo rating site.
// People post their OWN photos and rate them on a cute <-> beautiful spectrum.
// Photos that hold near a 50/50 split across 3+ ratings earn the Cute-iful crown.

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

// ---------- data ----------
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
    photo: '/uploads/' + post.photo,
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
  storage: multer.diskStorage({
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

app.use(express.json());
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- API ----------

// List posts (newest first). Posts with 3+ reports are hidden pending review.
app.get('/api/posts', (req, res) => {
  const data = loadData();
  const posts = data.posts
    .filter((p) => (p.reports || 0) < 3)
    .map(summarize)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ posts });
});

// Leaderboard: top 5 by balance score (needs at least 3 ratings).
app.get('/api/leaderboard', (req, res) => {
  const data = loadData();
  const board = data.posts
    .filter((p) => (p.reports || 0) < 3)
    .map(summarize)
    .filter((p) => p.ratingCount >= 3 && p.balance !== null)
    .sort((a, b) => b.balance - a.balance)
    .slice(0, 5);
  res.json({ board });
});

// Create a post. The poster confirms the photo is their cat (or they have
// the owner's permission) and that it is safe for all ages.
app.post('/api/posts', upload.single('photo'), (req, res) => {
  const { name, caption, rating, confirmSelf, confirmAdult } = req.body;
  if (!req.file) return res.status(400).json({ error: 'Please choose a photo.' });
  if (!name || !name.trim()) return res.status(400).json({ error: 'Please add a display name.' });
  if (confirmSelf !== 'true') {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'You can only post a cat you have permission to share.' });
  }
  if (confirmAdult !== 'true') {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'Please confirm this photo is safe for all ages.' });
  }
  const opening = Number(rating);
  const post = {
    id: crypto.randomUUID(),
    name: name.trim().slice(0, 40),
    caption: (caption || '').trim().slice(0, 200),
    photo: req.file.filename,
    createdAt: new Date().toISOString(),
    ratings: Number.isFinite(opening) ? [Math.min(100, Math.max(0, opening))] : [],
    reports: 0,
  };
  const data = loadData();
  data.posts.push(post);
  saveData(data);
  res.status(201).json({ post: summarize(post) });
});

// Rate a post on the cute <-> beautiful spectrum (0-100).
app.post('/api/posts/:id/rate', (req, res) => {
  const rating = Number(req.body.rating);
  if (!Number.isFinite(rating) || rating < 0 || rating > 100) {
    return res.status(400).json({ error: 'Rating must be between 0 and 100.' });
  }
  const data = loadData();
  const post = data.posts.find((p) => p.id === req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  post.ratings.push(Math.round(rating));
  saveData(data);
  res.json({ post: summarize(post) });
});

// Report a post. Three reports hide it until the admin reviews it.
app.post('/api/posts/:id/report', (req, res) => {
  const data = loadData();
  const post = data.posts.find((p) => p.id === req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  post.reports = (post.reports || 0) + 1;
  saveData(data);
  res.json({ ok: true, reports: post.reports });
});

// Admin: remove a post. Requires the x-admin-key header to match ADMIN_KEY.
app.delete('/api/posts/:id', (req, res) => {
  if (!ADMIN_KEY || req.get('x-admin-key') !== ADMIN_KEY) {
    return res.status(403).json({ error: 'Admin key required.' });
  }
  const data = loadData();
  const idx = data.posts.findIndex((p) => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Post not found.' });
  const [removed] = data.posts.splice(idx, 1);
  fs.unlink(path.join(UPLOAD_DIR, removed.photo), () => {});
  saveData(data);
  res.json({ ok: true });
});

// Admin: see hidden (reported) posts.
app.get('/api/admin/hidden', (req, res) => {
  if (!ADMIN_KEY || req.get('x-admin-key') !== ADMIN_KEY) {
    return res.status(403).json({ error: 'Admin key required.' });
  }
  const data = loadData();
  res.json({ posts: data.posts.filter((p) => (p.reports || 0) >= 3).map(summarize) });
});

// Multer / upload errors
app.use((err, req, res, next) => {
  if (err) return res.status(400).json({ error: err.message });
  next();
});

app.listen(PORT, () => {
  console.log(`Cute-iful is running on port ${PORT}`);
});
