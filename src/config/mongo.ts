import mongoose from "mongoose";

// Un cliente por instancia de Vercel. El driver recupera la conexión tras
// cortes transitorios. Solo un fallo inicial o un cierre permite crear otro.
let client: Promise<typeof mongoose> | undefined;
let probe: Promise<void> | undefined;
mongoose.connection.on("close", () => {
  client = undefined;
  probe = undefined;
});

export async function ensureDb(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;
  if (mongoose.connection.readyState === 3) throw new Error("Mongo closing");

  if (!client) {
    const uri = process.env.DB_URI;
    if (!uri) throw new Error("No mongo DB_URI");
    client = mongoose.connect(uri, {
      appName: "nicole-app-interna",
      maxPoolSize: 3,
      minPoolSize: 0,
      maxIdleTimeMS: 60000,
      serverSelectionTimeoutMS: 8000,
      socketTimeoutMS: 45000,
    }).catch((error) => {
      client = undefined;
      throw error;
    });
  }
  await client;

  // Tras una suspensión, readyState puede estar desactualizado.
  // Compartir la comprobación y propagar el fallo al middleware (503).
  const connection = mongoose.connection;
  if (connection.readyState !== 1) {
    if (!connection.db || connection.readyState === 3) throw new Error("Mongo unavailable");
    probe ??= connection.db.admin().ping().then(() => {}).finally(() => {
      probe = undefined;
    });
    await probe;
  }
}

async function dbConnect(): Promise<boolean> {
  try {
    await ensureDb();
    console.log("*** SUCCESSFULLY CONNECTED TO DATABASE NICOLE ORDER APP FRIENDDD  ***");
    return true;
  } catch (error) {
    console.log("*** CONECTION FAILED ***", error);
    return false;
  }
}

export default dbConnect;
