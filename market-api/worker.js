// WARTEX Market API — Cloudflare Worker + D1.
// Ödeme yok: bu servis yalnızca mağaza ve ilan (başlık, açıklama, özellikler, fotoğraf) saklar.
const CATS = ['key', 'game', 'software', 'design'];
const BLOCKED = ['hile', 'cheat', 'aimbot', 'wallhack', 'exploit', 'executor', 'injector', 'spoofer', 'keylogger', 'stealer', 'ransomware', 'malware', 'botnet', 'ddos', 'cracked', 'crackli', 'carding', 'hack'];
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Authorization,Content-Type', 'Access-Control-Max-Age': '86400' };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra } });
const fail = (error, status = 400) => json({ error }, status);
const now = () => Date.now();
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const blockedWord = (...parts) => { const t = parts.join(' ').toLocaleLowerCase('tr-TR'); return BLOCKED.find(w => t.includes(w)); };

async function currentUser(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  try {
    const r = await fetch(env.AUTH_API.replace(/\/$/, '') + '/api/auth/me', { headers: { Authorization: auth }, cf: { cacheTtl: 0 } });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d.user || !d.user.id) return null;
    return { id: String(d.user.id), name: clean(d.user.global_name || d.user.username || 'Discord kullanıcısı', 60), username: clean(d.user.username || '', 60) };
  } catch (_) { return null; }
}
const isAdmin = (u, env) => !!u && String(env.ADMIN_IDS || '').split(',').map(s => s.trim()).filter(Boolean).includes(u.id);
const parseJson = async request => { try { return await request.json(); } catch (_) { return null; } };
const rowProduct = (p, withDesc) => ({
  id: p.id, title: p.title, category: p.category, store_id: p.store_id, store_name: p.store_name, seller: p.owner_name, seller_id: p.owner_id,
  images: JSON.parse(p.image_ids || '[]'), created_at: p.created_at,
  ...(withDesc ? { description: p.description, features: JSON.parse(p.features || '[]') } : { summary: p.description.slice(0, 140) })
});
const SELECT = 'SELECT p.*, s.name AS store_name, s.owner_name FROM products p JOIN stores s ON s.id = p.store_id';

function validateProduct(b, user) {
  const title = clean(b.title, 80), description = clean(b.description, 1500), category = clean(b.category, 20);
  if (title.length < 3) return { error: 'Başlık en az 3 karakter olmalı.' };
  if (!CATS.includes(category)) return { error: 'Geçersiz kategori.' };
  if (description.length < 20) return { error: 'Açıklama en az 20 karakter olmalı.' };
  const features = (Array.isArray(b.features) ? b.features : []).map(x => clean(x, 90)).filter(Boolean).slice(0, 10);
  const images = (Array.isArray(b.images) ? b.images : []).map(x => clean(x, 64)).filter(Boolean).slice(0, 4);
  const bad = blockedWord(title, description, features.join(' '));
  if (bad) return { error: 'Bu ilan WARTEX Market kurallarına aykırı içerik barındırıyor (“' + bad + '”). Hile, exploit, zararlı yazılım ve benzeri ürünler yasaktır.' };
  return { title, description, category, features, images };
}

async function ownedImages(env, user, ids) {
  if (!ids.length) return true;
  const q = await env.DB.prepare('SELECT id FROM images WHERE owner_id = ? AND id IN (' + ids.map(() => '?').join(',') + ')').bind(user.id, ...ids).all();
  return q.results.length === ids.length;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (!path.startsWith('/api/market')) return fail('Bulunamadı.', 404);
    const route = path.slice('/api/market'.length) || '/';
    const m = request.method;
    try {
      // ---------- herkese açık ----------
      if (m === 'GET' && route === '/products') {
        const q = clean(url.searchParams.get('q'), 60).toLocaleLowerCase('tr-TR');
        const cat = clean(url.searchParams.get('category'), 20);
        const rows = (await env.DB.prepare(SELECT + " WHERE p.status = 'published' ORDER BY p.created_at DESC LIMIT 200").all()).results;
        const list = rows.filter(p => (!cat || p.category === cat) && (!q || (p.title + ' ' + p.description + ' ' + p.store_name).toLocaleLowerCase('tr-TR').includes(q)));
        return json({ products: list.map(p => rowProduct(p, false)) }, 200, { 'Cache-Control': 'public, max-age=20' });
      }
      let mm;
      if (m === 'GET' && (mm = route.match(/^\/products\/([\w-]+)$/))) {
        const p = await env.DB.prepare(SELECT + " WHERE p.id = ? AND p.status = 'published'").bind(mm[1]).first();
        if (!p) return fail('İlan bulunamadı.', 404);
        return json({ product: rowProduct(p, true) });
      }
      if (m === 'GET' && (mm = route.match(/^\/image\/([\w-]+)$/))) {
        const img = await env.DB.prepare('SELECT mime, data FROM images WHERE id = ?').bind(mm[1]).first();
        if (!img) return new Response('Yok', { status: 404, headers: CORS });
        const bin = Uint8Array.from(atob(img.data), c => c.charCodeAt(0));
        return new Response(bin, { headers: { 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', ...CORS } });
      }

      // ---------- giriş gerektirir ----------
      const user = await currentUser(request, env);
      if (!user) return fail('Önce Discord ile giriş yapmalısın.', 401);
      const admin = isAdmin(user, env);

      if (m === 'GET' && route === '/me') {
        const store = await env.DB.prepare('SELECT * FROM stores WHERE owner_id = ?').bind(user.id).first();
        const products = store ? (await env.DB.prepare(SELECT + ' WHERE p.owner_id = ? ORDER BY p.created_at DESC').bind(user.id).all()).results.map(p => ({ ...rowProduct(p, true), status: p.status })) : [];
        return json({ user: { id: user.id, name: user.name, username: user.username, admin }, store: store || null, products });
      }

      if (m === 'PUT' && route === '/store') {
        const b = await parseJson(request); if (!b) return fail('Geçersiz istek.');
        const name = clean(b.name, 40), description = clean(b.description, 300);
        if (name.length < 3) return fail('Mağaza adı en az 3 karakter olmalı.');
        const bad = blockedWord(name, description); if (bad) return fail('Mağaza bilgileri kurallara aykırı içerik barındırıyor (“' + bad + '”).');
        const taken = await env.DB.prepare('SELECT id FROM stores WHERE lower(name) = lower(?) AND owner_id != ?').bind(name, user.id).first();
        if (taken) return fail('Bu mağaza adı kullanımda.');
        const existing = await env.DB.prepare('SELECT id FROM stores WHERE owner_id = ?').bind(user.id).first();
        if (existing) await env.DB.prepare('UPDATE stores SET name = ?, description = ?, owner_name = ?, updated_at = ? WHERE id = ?').bind(name, description, user.name, now(), existing.id).run();
        else await env.DB.prepare('INSERT INTO stores (id, owner_id, owner_name, name, description, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').bind(crypto.randomUUID(), user.id, user.name, name, description, now(), now()).run();
        return json({ store: await env.DB.prepare('SELECT * FROM stores WHERE owner_id = ?').bind(user.id).first() });
      }

      if (m === 'POST' && route === '/images') {
        const b = await parseJson(request); const mt = String(b && b.data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
        if (!mt) return fail('Yalnızca JPG, PNG veya WebP yüklenebilir.');
        if (mt[2].length > 450000) return fail('Görsel çok büyük (en fazla ~330 KB).');
        const count = (await env.DB.prepare('SELECT COUNT(*) c FROM images WHERE owner_id = ?').bind(user.id).first()).c;
        if (count >= 60 && !admin) return fail('Görsel yükleme sınırına ulaştın.', 429);
        const id = crypto.randomUUID();
        await env.DB.prepare('INSERT INTO images (id, owner_id, mime, data, created_at) VALUES (?,?,?,?,?)').bind(id, user.id, mt[1], mt[2], now()).run();
        return json({ id });
      }

      if (m === 'POST' && route === '/products') {
        const store = await env.DB.prepare('SELECT id FROM stores WHERE owner_id = ?').bind(user.id).first();
        if (!store) return fail('Önce mağazanı oluşturmalısın.');
        const b = await parseJson(request); if (!b) return fail('Geçersiz istek.');
        const v = validateProduct(b, user); if (v.error) return fail(v.error);
        if (!(await ownedImages(env, user, v.images))) return fail('Görsel doğrulanamadı.');
        const total = (await env.DB.prepare("SELECT COUNT(*) c FROM products WHERE owner_id = ? AND status != 'removed'").bind(user.id).first()).c;
        if (total >= 30 && !admin) return fail('En fazla 30 ilan yayınlayabilirsin.', 429);
        const recent = (await env.DB.prepare('SELECT COUNT(*) c FROM products WHERE owner_id = ? AND created_at > ?').bind(user.id, now() - 3600000).first()).c;
        if (recent >= 10 && !admin) return fail('Çok hızlı ilan ekliyorsun. Biraz sonra tekrar dene.', 429);
        const id = crypto.randomUUID();
        await env.DB.prepare('INSERT INTO products (id, store_id, owner_id, title, category, description, features, image_ids, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .bind(id, store.id, user.id, v.title, v.category, v.description, JSON.stringify(v.features), JSON.stringify(v.images), 'published', now(), now()).run();
        return json({ id }, 201);
      }

      if ((m === 'PUT' || m === 'DELETE') && (mm = route.match(/^\/products\/([\w-]+)$/))) {
        const p = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(mm[1]).first();
        if (!p) return fail('İlan bulunamadı.', 404);
        if (p.owner_id !== user.id && !admin) return fail('Bu ilan sana ait değil.', 403);
        if (m === 'DELETE') { await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(p.id).run(); return json({ ok: true }); }
        const b = await parseJson(request); if (!b) return fail('Geçersiz istek.');
        const v = validateProduct(b, user); if (v.error) return fail(v.error);
        if (!(await ownedImages(env, { id: p.owner_id }, v.images))) return fail('Görsel doğrulanamadı.');
        await env.DB.prepare('UPDATE products SET title=?, category=?, description=?, features=?, image_ids=?, updated_at=? WHERE id=?')
          .bind(v.title, v.category, v.description, JSON.stringify(v.features), JSON.stringify(v.images), now(), p.id).run();
        return json({ ok: true });
      }

      if (m === 'POST' && route === '/report') {
        const b = await parseJson(request); const pid = clean(b && b.product_id, 64), reason = clean(b && b.reason, 300);
        if (!pid || reason.length < 5) return fail('Bildirim nedenini yaz.');
        await env.DB.prepare('INSERT INTO reports (id, product_id, reporter_id, reason, created_at) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(), pid, user.id, reason, now()).run();
        return json({ ok: true });
      }

      if (m === 'GET' && route === '/admin/reports' && admin) {
        return json({ reports: (await env.DB.prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT 100').all()).results });
      }
      return fail('Bulunamadı.', 404);
    } catch (e) {
      return fail('Sunucu hatası.', 500);
    }
  }
};
