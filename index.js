require('dotenv').config();
const fs = require('fs');
const path = require('path');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const Database = require('better-sqlite3');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, downloadMediaMessage } = require('@whiskeysockets/baileys');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(process.env.DB_FILE || path.join(DATA_DIR, 'pengaduan.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS sessions (jid TEXT PRIMARY KEY, state TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tickets (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 ticket_no TEXT UNIQUE NOT NULL,
 jid TEXT NOT NULL,
 service TEXT NOT NULL,
 data TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'DITERIMA',
 note TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 ticket_no TEXT NOT NULL,
 kind TEXT NOT NULL,
 filename TEXT,
 path TEXT,
 created_at TEXT NOT NULL
);`);

const ADMIN_NUMBERS = (process.env.ADMIN_NUMBERS || '').split(',').map(x=>x.trim().replace(/\D/g,'')).filter(Boolean);
const OPENING = `🇮🇩 *SELAMAT DATANG DI PORTAL PENGADUAN DAN ASPIRASI MASYARAKAT YONIF TP 953/HARIMAU RAWA* 🇮🇩\n\nPortal ini merupakan sarana komunikasi masyarakat untuk menyampaikan laporan, pengaduan, informasi, serta aspirasi. Kami akan menerima dan menindaklanjutinya sesuai ketentuan yang berlaku.\n\n*Apakah ada yang bisa kami bantu?* Silakan pilih layanan yang Anda perlukan:\n\n📋 *MENU*\n01 — PENGADUAN\n02 — SINERGI & ASPIRASI\n03 — INFORMASI\n04 — CEK STATUS\n05 — HUBUNGI PETUGAS\n06 — TENTANG PORTAL\n07 — KEADAAN DARURAT\n08 — PENGAWASAN ANGGOTA\n\nKetik *MENU* kapan saja untuk kembali ke menu utama.`;
const now=()=>new Date().toISOString();
const saveSession=(jid,state,data)=>db.prepare(`INSERT INTO sessions(jid,state,data,updated_at) VALUES(?,?,?,?) ON CONFLICT(jid) DO UPDATE SET state=excluded.state,data=excluded.data,updated_at=excluded.updated_at`).run(jid,state,JSON.stringify(data),now());
const getSession=(jid)=>{const r=db.prepare('SELECT * FROM sessions WHERE jid=?').get(jid); return r?{state:r.state,data:JSON.parse(r.data)}:null};
const clearSession=(jid)=>db.prepare('DELETE FROM sessions WHERE jid=?').run(jid);
const makeTicket=()=>{const d=new Date(); const date=d.toISOString().slice(0,10).replace(/-/g,''); const n=String((db.prepare("SELECT COUNT(*) c FROM tickets WHERE ticket_no LIKE ?").get(`953-${date}-%`).c||0)+1).padStart(4,'0'); return `953-${date}-${n}`};
const createTicket=(jid,service,data)=>{const t=makeTicket(); const n=now(); db.prepare('INSERT INTO tickets(ticket_no,jid,service,data,status,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(t,jid,service,JSON.stringify(data),'DITERIMA','',n,n); return t};
const getTicket=(t)=>db.prepare('SELECT * FROM tickets WHERE upper(ticket_no)=upper(?)').get(t);
const mainMenu=()=>OPENING;
const infoMenu=`ℹ️ *INFORMASI PORTAL*\n\nPilih informasi:\n01. Informasi Pelayanan\n02. Tata Cara Pengaduan\n03. Tata Cara Sinergi & Aspirasi\n04. Ketentuan Layanan\n05. Kembali ke Menu`;
const infoText={
 '01':'📌 *INFORMASI PELAYANAN*\nPortal menerima pengaduan, aspirasi/sinergi, permintaan informasi, komunikasi dengan petugas, laporan keadaan darurat, serta laporan pengawasan anggota sesuai ketentuan yang berlaku.',
 '02':'📝 *TATA CARA PENGADUAN*\nPilih MENU → 01, lalu jawab pertanyaan bot satu per satu. Sertakan kronologi yang jelas dan bukti pendukung jika tersedia. Setelah konfirmasi, sistem memberikan nomor tiket.',
 '03':'🤝 *TATA CARA SINERGI & ASPIRASI*\nPilih MENU → 02, isi identitas, jenis aspirasi/sinergi, uraian, gagasan, dan bukti/dokumen bila ada. Setelah konfirmasi, sistem memberikan pencatatan layanan.',
 '04':'📜 *KETENTUAN LAYANAN*\nGunakan layanan secara bertanggung jawab. Hindari informasi palsu, fitnah, spam, atau data pribadi yang tidak diperlukan. Laporan diproses sesuai ketentuan dan kewenangan yang berlaku.',
 '05':OPENING
};
const prompts={
 complaint:['Nama pelapor','Jenis pengaduan','Waktu & lokasi kejadian','Kronologi kejadian','Bukti pendukung (ketik TIDAK ADA bila tidak ada; Anda juga boleh kirim foto/video/dokumen setelah pertanyaan ini)','Nomor kontak yang dapat dihubungi'],
 synergy:['Nama','Jenis aspirasi/sinergi','Uraian aspirasi','Usulan/gagasan','Bukti/dokumen jika ada (ketik TIDAK ADA bila tidak ada; Anda juga boleh kirim file)','Nomor kontak yang dapat dihubungi'],
 officer:['Nama','Keperluan','Pesan','Nomor yang dapat dihubungi'],
 emergency:['Jenis keadaan darurat','Lokasi','Waktu kejadian','Kondisi saat ini','Nomor yang dapat dihubungi'],
 oversight:['Nama pelapor','Waktu & lokasi kejadian','Nama/identitas anggota apabila diketahui','Uraian kejadian','Bukti pendukung (ketik TIDAK ADA bila tidak ada; Anda juga boleh kirim file)','Nomor yang dapat dihubungi']
};
function normalizeText(msg){return (msg||'').trim();}
function messageText(m){return normalizeText(m.message?.conversation || m.message?.extendedTextMessage?.text || m.message?.imageMessage?.caption || m.message?.videoMessage?.caption || m.message?.documentMessage?.caption || '');}
function isMedia(m){return !!(m.message?.imageMessage||m.message?.videoMessage||m.message?.documentMessage||m.message?.audioMessage);}
function mediaKind(m){if(m.message?.imageMessage)return'image';if(m.message?.videoMessage)return'video';if(m.message?.documentMessage)return'document';if(m.message?.audioMessage)return'audio';return'unknown'}
function senderJid(m){return m.key.remoteJid;}
function displayNumber(jid){return jid.split('@')[0]}
async function send(sock,jid,text){await sock.sendMessage(jid,{text});}
function admin(jid){return ADMIN_NUMBERS.includes(displayNumber(jid).replace(/\D/g,''));}

async function handle(sock,m){
 if(!m.message || m.key.fromMe || m.key.remoteJid.endsWith('@g.us')) return;
 const jid=senderJid(m), text=messageText(m), upper=text.toUpperCase();
 if(upper==='MENU' || upper==='0' || upper==='START' || upper==='MULAI'){clearSession(jid); return send(sock,jid,OPENING);}
 if(admin(jid) && upper.startsWith('ADMIN ')) return handleAdmin(sock,jid,text);
 let s=getSession(jid);
 if(!s){ if(isMedia(m)) return send(sock,jid,OPENING+'\n\nSilakan ketik *MENU* untuk memilih layanan.'); return send(sock,jid,OPENING); }
 if(isMedia(m) && s.data.ticket_no){return await attachMedia(sock,m,s);}
 if(s.state==='MAIN') return routeMain(sock,jid,upper);
 if(s.state==='INFO') return routeInfo(sock,jid,upper);
 if(s.state==='STATUS') return statusFlow(sock,jid,text,s);
 if(s.state==='FORM') return formFlow(sock,m,text,s);
 if(s.state==='CONFIRM') return confirmFlow(sock,jid,upper,s);
 if(s.state==='MEDIA_WAIT') return mediaWaitFlow(sock,jid,text,s);
 clearSession(jid); return send(sock,jid,OPENING);
}
async function routeMain(sock,jid,upper){
 if(!/^0[1-8]$/.test(upper)){return send(sock,jid,'❗ Pilihan tidak dikenali. Silakan ketik *01* sampai *08*, atau *MENU*.');}
 if(upper==='01') return startForm(sock,jid,'complaint','01 — PENGADUAN');
 if(upper==='02') return startForm(sock,jid,'synergy','02 — SINERGI & ASPIRASI');
 if(upper==='03'){saveSession(jid,'INFO',{});return send(sock,jid,infoMenu)}
 if(upper==='04'){saveSession(jid,'STATUS',{});return send(sock,jid,'🔎 *CEK STATUS TIKET*\nSilakan masukkan nomor tiket, contoh: *953-20260830-0001*');}
 if(upper==='05') return startForm(sock,jid,'officer','05 — HUBUNGI PETUGAS');
 if(upper==='06'){saveSession(jid,'MAIN',{});return send(sock,jid,'ℹ️ *TENTANG PORTAL*\n\nPortal ini menjadi sarana komunikasi masyarakat untuk menyampaikan laporan, pengaduan, informasi, dan aspirasi kepada YONIF TP 953/HARIMAU RAWA.\n\n*Fungsi:* menerima dan mencatat layanan, memberikan nomor tiket untuk layanan yang membutuhkan pencatatan, serta menyediakan informasi status.\n\n*Tata cara:* ketik MENU → pilih nomor layanan → jawab pertanyaan → periksa ringkasan → konfirmasi.\n\n*Ketentuan umum:* gunakan layanan secara bertanggung jawab; laporan ditindaklanjuti sesuai ketentuan, kewenangan, dan informasi yang tersedia.\n\nKetik *MENU* untuk kembali.');}
 if(upper==='07') return startForm(sock,jid,'emergency','07 — KEADAAN DARURAT');
 if(upper==='08') return startForm(sock,jid,'oversight','08 — PENGAWASAN ANGGOTA');
}
async function startForm(sock,jid,type,label){saveSession(jid,'FORM',{type,index:0,answers:{},label}); const p=prompts[type][0]; return send(sock,jid,`📝 *${label}*\n\n${numberEmoji(1)} *${p}*\n\nKetik *BATAL* untuk membatalkan.`)}
function numberEmoji(n){return ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣'][n-1]||`${n}.`}
async function formFlow(sock,m,text,s){
 if(text.toUpperCase()==='BATAL'){clearSession(s.jid||m.key.remoteJid); return send(sock,m.key.remoteJid,OPENING)}
 const jid=m.key.remoteJid, type=s.data.type, idx=s.data.index, key=prompts[type][idx];
 if(isMedia(m)){ if(idx===4 && ['complaint','synergy','oversight'].includes(type)){s.data.answers[key]='MEDIA_PENDING';s.data.index++;saveSession(jid,'MEDIA_WAIT',s.data);return send(sock,jid,'📎 Bukti diterima. Sekarang Anda dapat mengirim file tambahan (foto/video/dokumen) atau ketik *LANJUT* untuk melanjutkan ke nomor kontak.')} return send(sock,jid,'⚠️ Saat ini saya membutuhkan jawaban teks. Silakan kirim sesuai pertanyaan.'); }
 if(!text){return send(sock,jid,`⚠️ Jawaban belum terbaca. Mohon isi: *${key}*`)}
 s.data.answers[key]=text;
 if(idx+1<prompts[type].length){s.data.index++;saveSession(jid,'FORM',s.data);return send(sock,jid,`${numberEmoji(idx+2)} *${prompts[type][idx+1]}*`)}
 return showConfirmation(sock,jid,s.data);
}
async function mediaWaitFlow(sock,jid,text,s){
 if(text.toUpperCase()==='BATAL'){clearSession(jid);return send(sock,jid,OPENING)}
 if(text.toUpperCase()!=='LANJUT') return send(sock,jid,'📎 Silakan kirim bukti/file tambahan atau ketik *LANJUT* untuk meneruskan.');
 s.data.index=5; saveSession(jid,'FORM',s.data); return send(sock,jid,`6️⃣ *${prompts[s.data.type][5]}*`);
}
async function showConfirmation(sock,jid,data){saveSession(jid,'CONFIRM',data);const a=data.answers;let out=`🔍 *KONFIRMASI DATA*\n\n*Layanan:* ${data.label}\n`;for(const [k,v] of Object.entries(a)) out+=`• *${k}:* ${v}\n`;out+='\nKetik *YA* untuk mengirim dan mencatat laporan.\nKetik *TIDAK* untuk membatalkan.';return send(sock,jid,out)}
async function confirmFlow(sock,jid,upper,s){if(upper==='TIDAK'||upper==='BATAL'){clearSession(jid);return send(sock,jid,'❌ Layanan dibatalkan.\n\n'+OPENING)}if(upper!=='YA')return send(sock,jid,'Ketik *YA* untuk konfirmasi atau *TIDAK* untuk membatalkan.');const t=createTicket(jid,s.data.label,s.data.answers);s.data.ticket_no=t;saveSession(jid,'MEDIA_WAIT',{...s.data});const type=s.data.type;let msg=`✅ *LAPORAN BERHASIL DICATAT*\n\n🎫 *Nomor tiket:* ${t}\n📌 *Layanan:* ${s.data.label}\n📅 *Tanggal:* ${new Date().toLocaleString('id-ID')}\n📊 *Status:* DITERIMA\n\nSimpan nomor tiket ini untuk menggunakan MENU 04 — CEK STATUS.`;if(['complaint','synergy','oversight','emergency'].includes(type))msg+='\n\n📎 Jika ada bukti/file tambahan, kirim sekarang. Ketik *SELESAI* jika tidak ada.';else{clearSession(jid);msg+='\n\nTerima kasih. Permintaan Anda akan diteruskan kepada petugas.';}return send(sock,jid,msg)}
async function attachMedia(sock,m,s){const jid=m.key.remoteJid,t=s.data.ticket_no;const dir=path.join(DATA_DIR,'uploads',t);fs.mkdirSync(dir,{recursive:true});try{const buf=await downloadMediaMessage(m,'buffer',{});const ext=(m.message?.documentMessage?.fileName||'').split('.').pop()||mediaKind(m);const filename=`${Date.now()}-${mediaKind(m)}.${ext}`;const fp=path.join(dir,filename);fs.writeFileSync(fp,buf);db.prepare('INSERT INTO media(ticket_no,kind,filename,path,created_at) VALUES(?,?,?,?,?)').run(t,mediaKind(m),filename,fp,now());await send(sock,jid,'📎 Bukti berhasil diterima dan dilampirkan ke tiket *'+t+'*. Kirim file lain bila perlu, atau ketik *SELESAI*.');}catch(e){await send(sock,jid,'⚠️ File belum dapat disimpan. Silakan coba kirim ulang.');console.error(e)} }
async function statusFlow(sock,jid,text,s){const t=text.trim();if(!/^953-\d{8}-\d{4}$/i.test(t))return send(sock,jid,'❗ Format tiket tidak sesuai. Contoh: *953-20260830-0001*');const r=getTicket(t);if(!r)return send(sock,jid,'🔎 Nomor tiket tidak ditemukan. Pastikan nomor tiket benar. Ketik *MENU* untuk layanan lain.');const d=JSON.parse(r.data);clearSession(jid);return send(sock,jid,`🔎 *STATUS TIKET*\n\n🎫 Nomor tiket: *${r.ticket_no}*\n📅 Tanggal laporan: ${new Date(r.created_at).toLocaleString('id-ID')}\n📌 Jenis layanan: ${r.service}\n📊 Status: *${r.status}*\n📝 Keterangan tindak lanjut: ${r.note||'Belum ada keterangan tambahan.'}\n\nKetik *MENU* untuk kembali.`)}
async function routeInfo(sock,jid,upper){if(['01','02','03','04','05'].includes(upper)){clearSession(jid);return send(sock,jid,infoText[upper])}return send(sock,jid,'Pilih *01–05* pada submenu INFORMASI, atau ketik *MENU*.')}
async function handleAdmin(sock,jid,text){const parts=text.trim().split(/\s+/);const cmd=(parts[1]||'').toUpperCase();if(cmd==='TIKET'&&parts[2]){const r=getTicket(parts[2]);if(!r)return send(sock,jid,'Tiket tidak ditemukan.');return send(sock,jid,`🎫 ${r.ticket_no}\nLayanan: ${r.service}\nStatus: ${r.status}\nDibuat: ${new Date(r.created_at).toLocaleString('id-ID')}\nKeterangan: ${r.note||'-'}\nPengirim: ${r.jid}`)}if(cmd==='STATUS'&&parts[2]&&parts[3]){const status=parts[3].toUpperCase();if(!['DITERIMA','DIPROSES','SELESAI'].includes(status))return send(sock,jid,'Status hanya DITERIMA, DIPROSES, atau SELESAI.');const note=parts.slice(4).join(' ')||'';const r=getTicket(parts[2]);if(!r)return send(sock,jid,'Tiket tidak ditemukan.');db.prepare('UPDATE tickets SET status=?,note=?,updated_at=? WHERE ticket_no=?').run(status,note,now(),r.ticket_no);await send(sock,r.jid,`🔔 *PEMBARUAN STATUS TIKET*\n\n🎫 ${r.ticket_no}\n📊 Status: *${status}*\n📝 ${note||'Tidak ada keterangan tambahan.'}\n\nKetik *MENU* untuk layanan lain.`);return send(sock,jid,'✅ Status tiket berhasil diperbarui.')}return send(sock,jid,'Perintah admin:\nADMIN TIKET <nomor tiket>\nADMIN STATUS <nomor tiket> DITERIMA|DIPROSES|SELESAI <keterangan>')}

async function start(){const {state,saveCreds}=await useMultiFileAuthState(path.join(__dirname,'auth_info_baileys'));const {version}=await fetchLatestBaileysVersion();const sock=makeWASocket({version,auth:state,logger:pino({level:'silent'}),browser:['Portal Pengaduan','Chrome','1.0.0'],markOnlineOnConnect:false});sock.ev.on('creds.update',saveCreds);sock.ev.on('connection.update',u=>{const {connection,lastDisconnect,qr}=u;if(qr)qrcode.generate(qr,{small:true});if(connection==='open')console.log('✅ Bot WhatsApp YONIF TP 953/HARIMAU RAWA aktif.');if(connection==='close'){const shouldReconnect=lastDisconnect?.error?.output?.statusCode!==DisconnectReason.loggedOut;console.log('Koneksi terputus.',shouldReconnect?'Menghubungkan kembali...':'Logout. Hapus auth_info_baileys untuk scan ulang.');if(shouldReconnect)start();}});sock.ev.on('messages.upsert',async({messages})=>{for(const m of messages){try{await handle(sock,m)}catch(e){console.error('Handler error',e)}}});}
start().catch(console.error);
