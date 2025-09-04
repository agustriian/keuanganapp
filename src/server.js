import express from "express";
import cors from "cors";
import morgan from "morgan";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import * as XLSX from "xlsx";

dotenv.config();
const app = express();
const prisma = new PrismaClient();

const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || "devsecret";

app.use(cors());
app.use(express.json());
app.use(morgan("dev"));

// Healthcheck (public)
app.get("/", (_, res) => res.json({ ok: true, name: "keuangan-app" }));

/* -------------------- AUTH -------------------- */
app.post("/auth/register", async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!email || !password) return res.status(400).json({ message: "Email & password wajib" });
    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) return res.status(409).json({ message: "Email sudah terdaftar" });
    const hash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { name: name || email.split("@")[0], email, password: hash, currency: "IDR" }
    });
    const token = jwt.sign({ uid: user.id }, JWT_SECRET, { expiresIn: "7d" });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Gagal register" });
  }
});

app.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.password) return res.status(401).json({ message: "Email atau password salah" });
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(401).json({ message: "Email atau password salah" });
    const token = jwt.sign({ uid: user.id }, JWT_SECRET, { expiresIn: "7d" });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Gagal login" });
  }
});

// Auth middleware
function auth(req, res, next) {
  const h = req.headers.authorization || "";
  const t = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!t) return res.status(401).json({ message: "Unauthorized" });
  try {
    const payload = jwt.verify(t, JWT_SECRET);
    req.userId = payload.uid;
    next();
  } catch (e) {
    return res.status(401).json({ message: "Token invalid" });
  }
}

// Semua route di bawah ini butuh auth
app.use(auth);

/* -------------------- WALLETS -------------------- */
app.get("/wallets", async (req, res) => {
  const userId = req.userId;
  const data = await prisma.wallet.findMany({ where: { userId, archived: false } });
  res.json(data);
});

app.post("/wallets", async (req, res) => {
  const userId = req.userId;
  const { name, type, opening } = req.body;
  const data = await prisma.wallet.create({ data: { userId, name, type, opening } });
  res.json(data);
});

/* -------------------- CATEGORIES -------------------- */
app.get("/categories", async (req, res) => {
  const userId = req.userId;
  const data = await prisma.category.findMany({ where: { userId } });
  res.json(data);
});

app.post("/categories", async (req, res) => {
  const userId = req.userId;
  const { name, kind, icon, color } = req.body;
  const data = await prisma.category.create({ data: { userId, name, kind, icon, color } });
  res.json(data);
});

/* -------------------- TRANSACTIONS -------------------- */
app.get("/transactions", async (req, res) => {
  const userId = req.userId;
  const { from, to, type, walletId } = req.query;
  const where = { userId };
  if (type) where.type = type;
  if (walletId) where.walletId = Number(walletId);
  if (from || to) where.txDate = {
    gte: from ? new Date(String(from)) : undefined,
    lte: to ? new Date(String(to)) : undefined,
  };
  const data = await prisma.transaction.findMany({
    where,
    orderBy: { txDate: "desc" },
    include: { category: true, wallet: true, relatedWallet: true }
  });
  res.json(data);
});

app.post("/transactions", async (req, res) => {
  const userId = req.userId;
  const { walletId, relatedWalletId, categoryId, type, amount, txDate, notes } = req.body;

  if (type === "transfer") {
    const result = await prisma.$transaction(async (tx) => {
      const out = await tx.transaction.create({
        data: { userId, walletId, relatedWalletId, type: "transfer", amount, txDate: new Date(txDate), notes }
      });
      const inc = await tx.transaction.create({
        data: { userId, walletId: relatedWalletId, relatedWalletId: walletId, type: "transfer", amount: amount * -1, txDate: new Date(txDate), notes: `Transfer in from ${walletId}` }
      });
      return { out, inc };
    });
    return res.json(result);
  }

  const data = await prisma.transaction.create({
    data: { userId, walletId, relatedWalletId, categoryId, type, amount, txDate: new Date(txDate), notes }
  });
  res.json(data);
});

app.patch("/transactions/:id", async (req, res) => {
  const id = Number(req.params.id);
  const data = await prisma.transaction.update({ where: { id }, data: req.body });
  res.json(data);
});

app.delete("/transactions/:id", async (req, res) => {
  const id = Number(req.params.id);
  await prisma.transaction.delete({ where: { id } });
  res.json({ ok: true });
});

/* -------------------- BUDGETS -------------------- */
app.get("/budgets", async (req, res) => {
  const userId = req.userId;
  const { year, month } = req.query;
  const where = { userId };
  if (year) where.year = Number(year);
  if (month) where.month = Number(month);
  const data = await prisma.budget.findMany({ where, include: { category: true } });
  res.json(data);
});

app.post("/budgets", async (req, res) => {
  const userId = req.userId;
  const { categoryId, year, month, limit } = req.body;
  const data = await prisma.budget.upsert({
    where: { userId_categoryId_year_month: { userId, categoryId, year, month } },
    create: { userId, categoryId, year, month, limit },
    update: { limit }
  });
  res.json(data);
});

/* -------------------- RECURRING BILLS -------------------- */
function nextDueDate(current, freq) {
  const d = new Date(current);
  if (freq === "weekly") d.setDate(d.getDate() + 7);
  else if (freq === "monthly") d.setMonth(d.getMonth() + 1);
  else if (freq === "quarterly") d.setMonth(d.getMonth() + 3);
  else if (freq === "yearly") d.setFullYear(d.getFullYear() + 1);
  return d;
}

app.get("/recurring-bills", async (req, res) => {
  const userId = req.userId;
  const data = await prisma.recurringBill.findMany({
    where: { userId },
    include: { wallet: true }
  });
  res.json(data);
});

app.post("/recurring-bills", async (req, res) => {
  const userId = req.userId;
  const { name, amount, walletId, nextDue, freq, autoCreate, notes } = req.body;
  const data = await prisma.recurringBill.create({
    data: { userId, name, amount, walletId, nextDue: new Date(nextDue), freq, autoCreate: !!autoCreate, notes }
  });
  res.json(data);
});

app.patch("/recurring-bills/:id", async (req, res) => {
  const id = Number(req.params.id);
  const data = await prisma.recurringBill.update({ where: { id }, data: req.body });
  res.json(data);
});

app.post("/recurring-bills/:id/pay", async (req, res) => {
  const userId = req.userId;
  const id = Number(req.params.id);
  const bill = await prisma.recurringBill.findUnique({ where: { id } });
  if (!bill || bill.userId !== userId) return res.status(404).json({ message: "Tagihan tidak ditemukan" });
  const tx = await prisma.transaction.create({
    data: {
      userId,
      walletId: bill.walletId,
      type: "expense",
      amount: bill.amount,
      txDate: new Date(),
      notes: `Bayar tagihan: ${bill.name}`
    }
  });
  const updated = await prisma.recurringBill.update({
    where: { id },
    data: { nextDue: nextDueDate(bill.nextDue, bill.freq) }
  });
  res.json({ tx, bill: updated });
});

/* -------------------- REPORTS -------------------- */
app.get("/reports/summary", async (req, res) => {
  const userId = req.userId;
  const { from, to } = req.query;
  const where = { userId };
  if (from || to) where.txDate = {
    gte: from ? new Date(String(from)) : undefined,
    lte: to ? new Date(String(to)) : undefined,
  };
  const txs = await prisma.transaction.findMany({ where });
  const totalIncome = txs.filter(t => t.type === "income").reduce((a, b) => a + Number(b.amount), 0);
  const totalExpense = txs.filter(t => t.type === "expense").reduce((a, b) => a + Number(b.amount), 0);
  const net = totalIncome - totalExpense;
  res.json({ totalIncome, totalExpense, net });
});

app.get("/reports/by-category", async (req, res) => {
  const userId = req.userId;
  const { from, to } = req.query;

  const data = await prisma.transaction.groupBy({
    by: ["categoryId", "type"],
    where: {
      userId,
      txDate: {
        gte: from ? new Date(String(from)) : undefined,
        lte: to ? new Date(String(to)) : undefined,
      },
    },
    _sum: { amount: true }
  });

  const ids = [...new Set(data.map(d => d.categoryId).filter(Boolean))];
  const cats = await prisma.category.findMany({ where: { id: { in: ids } } });
  const map = Object.fromEntries(cats.map(c => [c.id, c.name]));

  res.json(data.map(d => ({
    categoryId: d.categoryId,
    category: d.categoryId ? map[d.categoryId] : null,
    type: d.type,
    total: Number(d._sum.amount || 0)
  })));
});

// Excel export
app.get("/reports/export", async (req, res) => {
  const userId = req.userId;
  const { from, to } = req.query;
  const where = { userId };
  if (from || to) where.txDate = {
    gte: from ? new Date(String(from)) : undefined,
    lte: to ? new Date(String(to)) : undefined,
  };
  const txs = await prisma.transaction.findMany({
    where,
    orderBy: { txDate: "asc" },
    include: { category: true, wallet: true }
  });
  const summary = txs.reduce((acc, t) => {
    const inc = t.type === "income" ? Number(t.amount) : 0;
    const exp = t.type === "expense" ? Number(t.amount) : 0;
    acc.totalIncome += inc; acc.totalExpense += exp; acc.net += (inc - exp); return acc;
  }, { totalIncome: 0, totalExpense: 0, net: 0 });

  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.json_to_sheet([summary]);
  XLSX.utils.book_append_sheet(wb, ws1, "Summary");

  const rows = txs.map(t => ({
    Date: t.txDate.toISOString().slice(0,10),
    Wallet: t.wallet?.name,
    Category: t.category?.name || "",
    Type: t.type,
    Amount: Number(t.amount),
    Notes: t.notes || ""
  }));
  const ws2 = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws2, "Transactions");

  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", "attachment; filename=keuangan-export.xlsx");
  res.send(buf);
});

app.listen(PORT, () => console.log(`✅ Server jalan di http://localhost:${PORT}`));
