# Memasang editor artikel

Editor ada di `editor.html`: menulis artikel, dan mengatur topik kamus di Beranda. Supaya bisa login dan publish, editor butuh tiga hal yang hanya bisa dibuat oleh pemilik situs. Cukup dilakukan sekali.

```
Browser (editor.html) ──> Apps Script (Code.gs) ──> GitHub (commit) ──> deploy otomatis
                               │
                               ├── Google Sheet privat: daftar editor
                               └── Folder Google Drive privat: draf
```

**Jangan pernah menaruh token GitHub di repositori ini atau di chat.** Tempatnya hanya di Script Properties (langkah 3).

## 1. Token GitHub

1. Buka GitHub → foto profil → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. **Resource owner**: `Miskat-Shorthand`.
3. **Repository access**: *Only select repositories* → `msk`.
4. **Permissions** → **Repository permissions** → **Contents**: *Read and write*. Yang lain biarkan.
5. Pilih masa berlaku, buat token, lalu salin. Catat tanggal habisnya di kalender: setelah itu publish akan gagal sampai token diperbarui.

Kalau organisasi mewajibkan persetujuan, setujui tokennya di pengaturan organisasi → **Personal access tokens** → **Pending requests**.

## 2. Google Client ID (tombol "Login dengan Google")

1. Buka <https://console.cloud.google.com/> dan buat project baru.
2. Buka **Google Auth Platform**, isi nama aplikasi dan email, pilih audiens **External**.
3. Di menu **Audience**, klik **Publish app**. Tanpa ini hanya akun uji yang bisa login.
4. Di menu **Clients** → **Create client** → **Web application**. Di **Authorized JavaScript origins** isi alamat situs tanpa garis miring dan tanpa folder, misalnya `https://miskat-shorthand.github.io`. Kalau situs punya domain sendiri, tambahkan juga domain itu.
5. Salin **Client ID** (berakhiran `.apps.googleusercontent.com`).

## 3. Apps Script

Buat project **baru**. Jangan gabungkan dengan Apps Script yang sudah dipakai situs untuk kamus.

1. Buka <https://script.google.com/> → **New project**. Ganti seluruh isi `Code.gs` dengan isi [Code.gs](Code.gs).
2. **Project Settings** (ikon gerigi) → centang **Show "appsscript.json"**. Kembali ke **Editor**, ganti isi `appsscript.json` dengan [appsscript.json](appsscript.json).
3. **Project Settings** → **Script Properties**, tambahkan:

   | Property | Value |
   | --- | --- |
   | `GITHUB_TOKEN` | token dari langkah 1 |
   | `GOOGLE_CLIENT_ID` | Client ID dari langkah 2 |

4. Di **Editor**, pilih fungsi `setup` lalu **Run**. Google akan meminta izin. Karena ini script buatan sendiri, akan muncul peringatan "Google hasn't verified this app": klik **Advanced** → **Go to …**. Setelah selesai, log menampilkan tautan ke Sheet akses dan folder draf.
5. Pilih fungsi `checkSetup` lalu **Run**. Semua baris harus `OK`.
6. **Deploy** → **New deployment** → **Web app**. *Execute as*: **Me**. *Who has access*: **Anyone**. Salin **Web app URL** (berakhiran `/exec`).

*Anyone* berarti siapa pun bisa memanggil alamatnya, tapi tanpa login dari akun yang terdaftar semua permintaan ditolak.

## 4. Sambungkan ke situs

Isi [`assets/js/editor-config.js`](../assets/js/editor-config.js), lalu commit ke `main`:

```js
window.MSK_EDITOR_CONFIG = {
  apiUrl: "https://script.google.com/macros/s/…/exec",
  googleClientId: "….apps.googleusercontent.com"
};
```

Kedua nilai ini memang publik. Setelah tayang, buka `editor.html` di situs.

## Mengelola editor

Buka Sheet **MSK Editor - Akses**:

| Kolom | Isi |
| --- | --- |
| `email` | email akun Google |
| `contributor_id` | ID di sheet Contributor, misalnya `K000`. Jadi nama penulis untuk artikel baru |
| `aktif` | `ya` atau `tidak`. Selain `ya` dianggap tidak aktif |
| `catatan` | bebas |

Perubahan langsung berlaku. Tab **Log** mencatat siapa mempublish apa. Jangan ubah nama kolom, dan jangan bagikan Sheet ini ke publik.

Semua editor aktif bisa mengedit semua artikel dan topik kamus, dan langsung publish.

## Topik kamus

Kotak topik di Beranda diatur di `editor.html` → **Topik kamus**: tambah, ubah nama, keterangan, ikon, warna, dan letaknya, atau hapus. Hasil publish masuk ke [`assets/data/topics.json`](../assets/data/topics.json) dan dipakai oleh Beranda, Kamus, dan halaman Cari.

Kata mana yang masuk ke suatu topik diatur di Sheet kamus, bukan di editor:

| Kolom | Contoh | Arti |
| --- | --- | --- |
| `en-Topic` | `Formal; Basics` | kunci topik, harus sama dengan **Nama EN** di editor (huruf besar/kecil bebas) |
| `id-Topic` | `Formal; Kata Dasar` | nama Indonesia, urutannya sama |
| `my-Topic` | `Formal; Kata Asas` | nama Melayu, urutannya sama |

Satu kata bisa punya beberapa topik, dipisah titik koma.

- **Topik baru**: isi kolomnya di Sheet dulu. Topik itu lalu muncul di editor pada bagian **Ada di kamus, belum tampil di Beranda**, tinggal diketuk.
- **Belum ada kata di kamus** berarti belum ada baris di Sheet dengan nama topik itu. Kotaknya tetap tampil di Beranda, tapi isinya kosong.
- **Menghapus topik** di editor hanya menghapus kotaknya dari Beranda. Kata-katanya tetap ada di kamus.

## Perawatan

- **Token GitHub habis** (pesan "Token GitHub kedaluwarsa"): buat token baru, ganti nilai `GITHUB_TOKEN`. Tidak perlu deploy ulang.
- **`Code.gs` berubah**: tempel versi baru, lalu **Deploy** → **Manage deployments** → **Edit** → *Version*: **New version**. Jangan buat deployment baru, karena alamatnya ikut berubah.
- **Mengeluarkan semua orang sekaligus**: hapus property `SESSION_SECRET`, lalu jalankan `setup` lagi.
- **Mencoba tanpa menyentuh situs**: isi property `GITHUB_BRANCH` dengan nama branch percobaan. Hapus lagi kalau sudah yakin.
- **Menghapus artikel** belum ada di editor. Hapus foldernya di `articles/` lewat GitHub.
- **Draf yang dibuang** masuk ke Sampah Google Drive pemilik script.
- **Gambar yang dihapus** hilang dari situs, tapi tetap ada di riwayat Git yang publik.
