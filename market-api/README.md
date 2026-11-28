# WARTEX Market API (Cloudflare Worker + D1)

Ödeme içermez. Mağaza açma, ilan ekleme/düzenleme/silme, fotoğraf yükleme, ilan bildirme.
Giriş, mevcut Discord giriş servisine (`AUTH_API`) sorularak doğrulanır; yeni gizli anahtar gerekmez.

## Kurulum (bir kez, kendi bilgisayarında)
```
cd market-api
npx wrangler login
npx wrangler d1 create wartex-market          # çıkan database_id'yi wrangler.toml'a yaz
npx wrangler d1 execute wartex-market --remote --file=schema.sql
# wrangler.toml içindeki ADMIN_IDS alanına kendi Discord kullanıcı ID'ni yaz
npx wrangler deploy
```
Dağıtım sonrası adres `https://wartex-market-api.<hesap>.workers.dev` olur.
Site `index.html` içindeki `MARKET_API` sabiti bu adrese işaret etmelidir (varsayılan: mustimoruk11 hesabı).
