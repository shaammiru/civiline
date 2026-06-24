import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { Database } from "bun:sqlite";
import { networkInterfaces } from "node:os";
import path from "node:path";
import dgram from "node:dgram";

const app = express();
const server = createServer(app);
const io = new Server(server);
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const db = new Database("./queue.db", { create: true });

// 1. BUAT/UPDATE TABEL UTAMA (Mendukung Multi-loket dan Finished At)
db.run(`
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_number INTEGER NOT NULL, -- Diubah ke INTEGER agar murni angka
    status TEXT DEFAULT 'WAITING',
    counter_number INTEGER,        -- Mencatat loket mana yang memanggil (1, 2, atau 3)
    called_at DATETIME,            -- Waktu panggil
    finished_at DATETIME,          -- Waktu selesai dilayani
    created_at DATETIME DEFAULT (datetime('now', '+7 hours'))
  )
`);

db.run(`
  CREATE INDEX IF NOT EXISTS idx_tickets_date_status 
  ON tickets (date(created_at), status)
`);

// --- PREPARED STATEMENTS (OPTIMAL & KENCANG) ---
const queryLastTicket = db.prepare(`
  SELECT queue_number FROM tickets WHERE date(created_at) = ? ORDER BY id DESC LIMIT 1
`);

const insertTicket = db.prepare(`
  INSERT INTO tickets (queue_number) VALUES (?)
`);

const queryWaitingList = db.prepare(`
  SELECT id, queue_number FROM tickets WHERE date(created_at) = ? AND status = 'WAITING' ORDER BY id ASC LIMIT 1
`);

const queryCurrentProgress = db.prepare(`
  SELECT queue_number, counter_number FROM tickets WHERE date(created_at) = ? AND status = 'ON_PROGRESS' ORDER BY id DESC LIMIT 1
`);

const updateToFinished = db.prepare(`
  UPDATE tickets 
  SET status = 'FINISHED', finished_at = datetime('now', '+7 hours')
  WHERE date(created_at) = ? AND status = 'ON_PROGRESS' AND counter_number = ?
`);

const updateToProgress = db.prepare(`
  UPDATE tickets 
  SET status = 'ON_PROGRESS', counter_number = ?, called_at = datetime('now', '+7 hours')
  WHERE id = ?
`);
// ------------------------------------

function getTodayDateString(): string {
  return new Date().toLocaleDateString("sv-SE");
}

// REST API: Ambil Tiket Baru (Murni Angka dengan Padding 3 Digit)
app.post("/api/tickets", (req, res) => {
  const today = getTodayDateString();
  const lastTicket = queryLastTicket.get(today) as {
    queue_number: number;
  } | null;

  const nextNumber = lastTicket ? lastTicket.queue_number + 1 : 1;

  insertTicket.run(nextNumber);

  // Buat format padding 3 digit (001, 002, dst)
  const formattedNumber = String(nextNumber).padStart(3, "0");

  io.emit("update_screen");
  res.json({ success: true, queue_number: formattedNumber });
});

// Ubah bagian dalam app.get("/api/tickets/admin-list") saat me-map data atau kueri:
// Ubah query SQL-nya agar langsung di-format oleh SQLite menggunakan fungsi printf() bawaan:
app.get("/api/tickets/admin-list", (req, res) => {
  const today = getTodayDateString();
  const allTickets = db
    .prepare(
      `
      SELECT printf('%03d', queue_number) as queue_number, status, counter_number, time(created_at) as jam 
      FROM tickets 
      WHERE date(created_at) = ? 
      ORDER BY id DESC
    `,
    )
    .all(today);

  res.json(allTickets);
});

// Ubah bagian dalam app.get("/api/tickets/monitor"):
app.get("/api/tickets/monitor", (req, res) => {
  const today = getTodayDateString();
  const current = queryCurrentProgress.get(today) as {
    queue_number: number;
    counter_number: number;
  } | null;

  const waitingListRaw = db
    .prepare(
      `
    SELECT queue_number FROM tickets WHERE date(created_at) = ? AND status = 'WAITING' ORDER BY id ASC
  `,
    )
    .all(today) as { queue_number: number }[];

  res.json({
    current_calling: current
      ? String(current.queue_number).padStart(3, "0")
      : "-",
    current_counter: current ? current.counter_number : "-",
    waiting_list: waitingListRaw.map((t) =>
      String(t.queue_number).padStart(3, "0"),
    ),
  });
});

// Ubah bagian dalam app.get("/api/tickets/next"):
app.get("/api/tickets/next", (req, res) => {
  const today = getTodayDateString();
  const nextTicket = queryWaitingList.get(today) as {
    queue_number: number;
  } | null;

  res.json({
    queue_number: nextTicket
      ? String(nextTicket.queue_number).padStart(3, "0")
      : null,
  });
});

// SOCKET.IO: Handler Ambil Antrean Mengunci Mutex/Race Condition secara Sinkronus (Bun SQLite Safe)
io.on("connection", (socket) => {
  // SOCKET.IO: Handler Ambil Antrean (Di dalam io.on("connection"))
  socket.on("call_queue", (data) => {
    const { counter_number } = data;
    if (!counter_number) return;

    const today = getTodayDateString();

    updateToFinished.run(today, counter_number);

    const nextTicket = queryWaitingList.get(today) as {
      id: number;
      queue_number: number;
    } | null;

    if (nextTicket) {
      updateToProgress.run(counter_number, nextTicket.id);

      // Ubah angka asli menjadi format string padding 3 digit sebelum di-emit
      const formattedNumber = String(nextTicket.queue_number).padStart(3, "0");

      io.emit("play_audio", {
        queue_number: formattedNumber,
        counter_number: counter_number,
      });
      io.emit("update_screen");
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Civiline running on http://localhost:${PORT}`);
});
