import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { Database } from "bun:sqlite";
import path from "node:path";

const app = express();
const server = createServer(app);
const io = new Server(server);
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const db = new Database("./queue.db", { create: true });

// 1. BUAT TABEL UTAMA (Cukup tabel tickets saja)
db.run(`
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_number TEXT NOT NULL,
    status TEXT DEFAULT 'WAITING',
    created_at DATETIME DEFAULT (datetime('now', '+7 hours'))
  )
`);

db.run(`
  CREATE INDEX IF NOT EXISTS idx_tickets_date_status 
  ON tickets (date(created_at), status)
`);

// --- PREPARED STATEMENTS ---
const queryLastTicket = db.prepare(`
  SELECT queue_number FROM tickets WHERE date(created_at) = ? ORDER BY id DESC LIMIT 1
`);

const insertTicket = db.prepare(`
  INSERT INTO tickets (queue_number) VALUES (?)
`);

const queryWaitingList = db.prepare(`
  SELECT queue_number FROM tickets WHERE date(created_at) = ? AND status = 'WAITING' ORDER BY id ASC
`);

const queryCurrentProgress = db.prepare(`
  SELECT queue_number FROM tickets WHERE date(created_at) = ? AND status = 'ON_PROGRESS' ORDER BY id DESC LIMIT 1
`);

// Mengubah antrean WAITING terdepan menjadi ON_PROGRESS
const updateToProgress = db.prepare(`
  UPDATE tickets 
  SET status = 'ON_PROGRESS' 
  WHERE id = (
    SELECT id FROM tickets WHERE date(created_at) = ? AND status = 'WAITING' ORDER BY id ASC LIMIT 1
  )
`);

// Menyelesaikan antrean yang berstatus ON_PROGRESS sebelumnya
const updateToFinished = db.prepare(`
  UPDATE tickets 
  SET status = 'FINISHED' 
  WHERE date(created_at) = ? AND status = 'ON_PROGRESS'
`);
// ------------------------------------

function getTodayDateString(): string {
  return new Date().toLocaleDateString("sv-SE");
}

// REST API: Ambil Tiket Baru (Semua prefix murni 'A')
app.post("/api/tickets", (req, res) => {
  const today = getTodayDateString();
  const lastTicket = queryLastTicket.get(today) as {
    queue_number: string;
  } | null;

  let nextNumber = 1;
  if (lastTicket) {
    const lastNumber = Number.parseInt(
      lastTicket.queue_number.split("-")[1] || "0",
      10,
    );
    nextNumber = lastNumber + 1;
  }

  const formattedNumber = `A-${String(nextNumber).padStart(3, "0")}`;
  insertTicket.run(formattedNumber);

  io.emit("update_screen");
  res.json({ success: true, queue_number: formattedNumber });
});

// REST API: Ambil info nomor antrean paling atas yang berstatus WAITING (Untuk halaman Admin)
app.get("/api/tickets/next", (req, res) => {
  const today = getTodayDateString();
  const nextTicket = queryWaitingList.get(today) as {
    queue_number: string;
  } | null;

  res.json({ queue_number: nextTicket ? nextTicket.queue_number : null });
});

// REST API: Ambil semua riwayat tiket hari ini untuk tabel admin
app.get("/api/tickets/admin-list", (req, res) => {
  const today = getTodayDateString();
  const allTickets = db
    .prepare(
      `
    SELECT queue_number, status, time(created_at) as jam 
    FROM tickets 
    WHERE date(created_at) = ? 
    ORDER BY id DESC
  `,
    )
    .all(today) as { queue_number: string; status: string; jam: string }[];

  res.json(allTickets);
});

// REST API: Data untuk monitor TV
app.get("/api/tickets/monitor", (req, res) => {
  const today = getTodayDateString();
  const current = queryCurrentProgress.get(today) as {
    queue_number: string;
  } | null;
  const waitingList = queryWaitingList.all(today) as { queue_number: string }[];

  res.json({
    current_calling: current ? current.queue_number : "-",
    waiting_list: waitingList.map((t) => t.queue_number),
  });
});

// SOCKET.IO: Jalankan Aksi Panggil dari Admin Kursi Mana Saja
io.on("connection", (socket) => {
  socket.on("call_queue", () => {
    const today = getTodayDateString();

    // 1. Selesaikan antrean ON_PROGRESS yang sebelumnya (jika ada)
    updateToFinished.run(today);

    // 2. Naikkan antrean WAITING berikutnya menjadi ON_PROGRESS
    const result = updateToProgress.run(today);

    if (result.changes > 0) {
      // 3. Ambil nomor baru untuk dipanggil suara oleh TV
      const currentCall = queryCurrentProgress.get(today) as {
        queue_number: string;
      } | null;
      if (currentCall) {
        io.emit("play_audio", { queue_number: currentCall.queue_number });
      }
      io.emit("update_screen");
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Civiline running on http://localhost:${PORT}`);
});
