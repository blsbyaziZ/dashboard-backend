// server.js
import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";
import { GridFsStorage } from "multer-gridfs-storage";
import multer from "multer";
import Grid from "gridfs-stream";
import { Types } from "mongoose";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: "12mb" }));
app.use(express.urlencoded({ extended: true }));

const PORT = process.env.PORT || 4000;
const MONGO_URI = process.env.MONGO_URI;
if (!MONGO_URI) {
  console.error("MONGO_URI is missing in environment");
  process.exit(1);
}

// ===== Connect Mongo + GridFS setup =====
await mongoose.connect(MONGO_URI, { autoIndex: true });
const db = mongoose.connection;
let gfsBucket;
db.once("open", () => {
  gfsBucket = new mongoose.mongo.GridFSBucket(db.db, { bucketName: "uploads" });
  Grid(db.db, mongoose.mongo).collection("uploads");
  console.log("✅ MongoDB connected & GridFS ready");
});

// ===== Schemas =====
const ApplicantSchema = new mongoose.Schema({
  userId: { type: String, index: true, required: true },
  firstName: { type: String, default: "" },
  lastName: { type: String, default: "" },
  passport: { type: String, default: "" },
  lastPhotoFileId: { type: String, default: "" }
}, { timestamps: true });

const PhotoSchema = new mongoose.Schema({
  userId: { type: String, index: true, required: true },
  clientName: { type: String, index: true, required: true },
  fileId: { type: String, required: true },
  filename: { type: String, default: "" },
  mimetype: { type: String, default: "" },
  size: { type: Number, default: 0 }
}, { timestamps: true });

const Applicant = mongoose.models.Applicant || mongoose.model("Applicant", ApplicantSchema);
const Photo = mongoose.models.Photo || mongoose.model("Photo", PhotoSchema);

// ===== Multer + GridFS storage =====
const storage = new GridFsStorage({
  url: MONGO_URI,
  file: (req, file) => {
    const userId = (req.body.userId || "anonymous").toString().replace(/\s+/g, "_");
    const clientName = (req.body.clientName || "unknown").toString().replace(/\s+/g, "_");
    return {
      bucketName: "uploads",
      filename: `${Date.now()}_${userId}_${clientName}`,
      metadata: { userId, clientName, originalname: file.originalname }
    };
  }
});
const upload = multer({ storage });

// ===== Routes =====
app.get("/health", (req, res) => res.json({ ok: true }));

// GET applicants
app.get("/api/applicants", async (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) return res.status(400).json({ success: false, err: "userId required" });
    const items = await Applicant.find({ userId }).sort({ createdAt: -1 });
    res.json({ success: true, applicants: items });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// POST applicant
app.post("/api/applicants", async (req, res) => {
  try {
    const { userId, firstName, lastName, passport } = req.body || {};
    if (!userId) return res.status(400).json({ success: false, err: "userId required" });
    const doc = await Applicant.create({
      userId,
      firstName: (firstName || "").trim(),
      lastName: (lastName || "").trim(),
      passport: (passport || "").trim()
    });
    res.json({ success: true, applicant: doc });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// PUT applicant (update)
app.put("/api/applicants", async (req, res) => {
  try {
    const { id, userId, firstName, lastName, passport, lastPhotoFileId } = req.body || {};
    if (!id || !userId) return res.status(400).json({ success: false, err: "id & userId required" });
    const update = {};
    if (firstName !== undefined) update.firstName = firstName.trim();
    if (lastName !== undefined) update.lastName = lastName.trim();
    if (passport !== undefined) update.passport = passport.trim();
    if (lastPhotoFileId !== undefined) update.lastPhotoFileId = lastPhotoFileId;
    const doc = await Applicant.findOneAndUpdate({ _id: id, userId }, { $set: update }, { new: true });
    if (!doc) return res.status(404).json({ success: false, err: "not_found" });
    res.json({ success: true, applicant: doc });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// DELETE applicant
app.delete("/api/applicants", async (req, res) => {
  try {
    const { id, userId } = req.query;
    if (!id || !userId) return res.status(400).json({ success: false, err: "id & userId required" });
    const out = await Applicant.deleteOne({ _id: id, userId });
    if (out.deletedCount === 0) return res.status(404).json({ success: false, err: "not_found" });
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// Import many (bulk)
app.post("/api/applicants/import", async (req, res) => {
  try {
    const { userId, items } = req.body || {};
    if (!userId || !Array.isArray(items)) return res.status(400).json({ success: false, err: "userId & items[] required" });
    const payload = items.map(x => ({
      userId,
      firstName: (x.firstName || "").trim(),
      lastName: (x.lastName || "").trim(),
      passport: (x.passport || "").trim()
    })).filter(x => x.firstName || x.lastName || x.passport);
    if (!payload.length) return res.json({ success: true, inserted: 0 });
    const inserted = await Applicant.insertMany(payload);
    res.json({ success: true, inserted: inserted.length });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// POST /api/photos -> upload to GridFS and create Photo doc
app.post("/api/photos", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, err: "file required" });
    const userId = (req.body.userId || "anonymous").trim();
    const clientName = (req.body.clientName || "unknown").trim();
    const fileId = (req.file.id || req.file._id)?.toString();
    const photoDoc = await Photo.create({
      userId,
      clientName,
      fileId,
      filename: req.file.filename,
      mimetype: req.file.mimetype,
      size: req.file.size || 0
    });

    // Try update applicant if matching by first/last
    const [firstName, ...rest] = clientName.split(" ");
    const lastName = rest.join(" ").trim();
    if (firstName) {
      const candidate = await Applicant.findOne({ userId, firstName: firstName || "", lastName: lastName || "" });
      if (candidate) {
        candidate.lastPhotoFileId = fileId;
        await candidate.save();
      }
    }

    res.json({ success: true, id: photoDoc._id.toString(), fileId, clientName, userId });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "upload_failed" });
  }
});

// GET /api/photos?userId=...&clientName=...
app.get("/api/photos", async (req, res) => {
  try {
    const { userId, clientName } = req.query;
    if (!userId || !clientName) return res.status(400).json({ success: false, err: "userId & clientName required" });
    const photos = await Photo.find({ userId, clientName }).sort({ createdAt: -1 });
    res.json({ success: true, photos });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// GET file stream
app.get("/api/file/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) return res.status(400).json({ success: false, err: "invalid_id" });
    const _id = new Types.ObjectId(id);
    const files = await db.db.collection("uploads.files").find({ _id }).toArray();
    if (!files || !files.length) return res.status(404).json({ success: false, err: "file_not_found" });
    res.set("Content-Type", files[0].contentType || files[0].metadata?.mimetype || "application/octet-stream");
    const readstream = gfsBucket.openDownloadStream(_id);
    readstream.on("error", () => res.status(500).end());
    readstream.pipe(res);
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

// delete file optional
app.delete("/api/file/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) return res.status(400).json({ success: false, err: "invalid_id" });
    await gfsBucket.delete(new Types.ObjectId(id));
    await Photo.deleteMany({ fileId: id });
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, err: "server_error" });
  }
});

app.listen(PORT, () => console.log(`🚀 backend listening on http://localhost:${PORT}`));
