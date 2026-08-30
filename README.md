# Bot WhatsApp Portal Pengaduan & Aspirasi YONIF TP 953/HARIMAU RAWA

Bot berbasis Node.js + Baileys + SQLite. Pesan apa pun dari pengguna yang belum berada dalam sesi akan memunculkan kata pembuka. Ketik `MENU` untuk melihat layanan 01–08.

## Fitur
- Menu bertingkat 01–08.
- Alur pengisian berbeda untuk Pengaduan, Sinergi & Aspirasi, Hubungi Petugas, Keadaan Darurat, dan Pengawasan Anggota.
- Bukti pendukung dapat berupa teks, gambar, video, dokumen, atau audio.
- Nomor tiket otomatis, format `953-YYYYMMDD-XXXX`.
- Cek status tiket dari database SQLite.
- Admin dapat melihat tiket dan memperbarui status.
- Sesi percakapan tersimpan di SQLite sehingga dapat dilanjutkan.

## Instalasi
1. Install Node.js 20+.
2. Salin `.env.example` menjadi `.env`, lalu isi nomor admin dalam format internasional tanpa `+`.
3. Jalankan `npm install`.
4. Jalankan `npm start`.
5. Scan QR yang tampil di terminal dengan WhatsApp pada HP yang menjadi akun bot.

## Perintah admin
- `ADMIN TIKET 953-YYYYMMDD-XXXX`
- `ADMIN STATUS 953-YYYYMMDD-XXXX DIPROSES Keterangan tindak lanjut`
- `ADMIN STATUS 953-YYYYMMDD-XXXX SELESAI Keterangan tindak lanjut`

Catatan: simpan kredensial sesi dan database secara aman. Bot ini tidak menggantikan kanal darurat resmi.
