import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
const prisma = new PrismaClient();

async function main() {
  const password = await bcrypt.hash("demo123", 10);
  const user = await prisma.user.upsert({
    where: { email: "demo@demo.dev" },
    update: { password },
    create: { name: "Demo", email: "demo@demo.dev", currency: "IDR", password }
  });

  const wallets = await prisma.wallet.findMany({ where: { userId: user.id } });
  if (wallets.length === 0) {
    const cash = await prisma.wallet.create({
      data: { userId: user.id, name: "Cash", type: "cash", opening: 500000 }
    });
    const dana = await prisma.wallet.create({
      data: { userId: user.id, name: "Dana", type: "ewallet", opening: 250000 }
    });
    const incomeSalary = await prisma.category.create({
      data: { userId: user.id, name: "Gaji", kind: "income" }
    });
    const catMakan = await prisma.category.create({
      data: { userId: user.id, name: "Makan & Minum", kind: "expense" }
    });
    const catTransport = await prisma.category.create({
      data: { userId: user.id, name: "Transport", kind: "expense" }
    });
    await prisma.transaction.createMany({ data: [
      { userId: user.id, walletId: cash.id, type: "income", categoryId: incomeSalary.id, amount: 5000000, txDate: new Date(), notes: "Gaji bulanan" },
      { userId: user.id, walletId: cash.id, type: "expense", categoryId: catMakan.id, amount: 65000, txDate: new Date(), notes: "Sarapan" },
      { userId: user.id, walletId: dana.id, type: "expense", categoryId: catTransport.id, amount: 20000, txDate: new Date(), notes: "Ojek" }
    ]});
  }

  console.log("✅ Seed selesai. Login demo: demo@demo.dev / demo123");
}

main().catch(e => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
