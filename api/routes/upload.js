const express = require("express");
const multer = require("multer");
const sharp = require("sharp");
const path = require("path");
const fs = require("fs");
const { v4: uuidv4 } = require("uuid");
const defaultCloudinaryStorage = require("../services/cloudinaryImageStorage.service");
const requireAdminKey = require("../middleware/publishKeyAuth");

function createUploadRouter(options = {}) {
    const router = express.Router();
    const cloudinaryStorage = options.cloudinaryStorage || defaultCloudinaryStorage;
    const storageRoot = options.storageRoot || path.join(__dirname, "../../storage");
    const originalsDir = path.join(storageRoot, "originals");
    const thumbsDir = path.join(storageRoot, "thumbs");
    const tempDir = path.join(storageRoot, "temp");
    const renderRuntime = options.renderRuntime ?? process.env.RENDER === "true";

    [storageRoot, originalsDir, thumbsDir, tempDir].forEach(dir => {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });

    const storage = multer.diskStorage({
        destination(req, file, cb) { cb(null, tempDir); },
        filename(req, file, cb) {
            const ext = path.extname(file.originalname).toLowerCase();
            cb(null, uuidv4() + ext);
        }
    });

    const upload = multer({
        storage,
        limits: { fileSize: 20 * 1024 * 1024, files: 10 },
        fileFilter(req, file, cb) {
            const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
            if (!allowed.includes(file.mimetype)) return cb(new Error("Formato de imagem não permitido."));
            cb(null, true);
        }
    });

    // O upload altera armazenamento persistente: exige sessão administrativa.
    // A autenticação ocorre antes do Multer para não gravar arquivos temporários
    // de requisições não autorizadas.
    router.post("/", requireAdminKey, upload.array("imagem", 10), async (req, res) => {
        const processed = [];
        const cloudinaryCreated = [];
        try {
            if (!req.files?.length) {
                return res.status(400).json({ sucesso: false, mensagem: "Nenhuma imagem enviada." });
            }

            for (const file of req.files) {
                const ext = path.extname(file.filename).toLowerCase();
                const baseName = path.basename(file.filename, ext);
                const originalName = baseName + ext;
                const thumbName = baseName + ".webp";
                const metadata = await sharp(file.path).metadata();

                let originalUrl;
                let thumbUrl;
                let cloudinaryPublicId = null;
                let cloudinaryThumbPublicId = null;

                if (cloudinaryStorage.configured()) {
                    const original = await cloudinaryStorage.uploadFile(file.path, {
                        folder: "tratocore/products"
                    });
                    cloudinaryCreated.push(original.public_id);
                    const thumbBuffer = await sharp(file.path)
                        .rotate()
                        .resize(250, 250, { fit: "inside", withoutEnlargement: true })
                        .webp({ quality: 75 })
                        .toBuffer();
                    const thumb = await cloudinaryStorage.uploadBuffer(thumbBuffer, {
                        folder: "tratocore/product-thumbs"
                    });
                    cloudinaryCreated.push(thumb.public_id);
                    originalUrl = original.secure_url;
                    thumbUrl = thumb.secure_url;
                    cloudinaryPublicId = original.public_id;
                    cloudinaryThumbPublicId = thumb.public_id;
                } else if (renderRuntime) {
                    const error = new Error("Cloudinary indisponível. Configure o armazenamento permanente antes de enviar imagens.");
                    error.status = 503;
                    throw error;
                } else {
                    const originalFile = path.join(originalsDir, originalName);
                    const thumbFile = path.join(thumbsDir, thumbName);
                    fs.copyFileSync(file.path, originalFile);
                    await sharp(file.path).rotate()
                        .resize(250, 250, { fit: "inside", withoutEnlargement: true })
                        .webp({ quality: 75 }).toFile(thumbFile);
                    originalUrl = "/storage/originals/" + originalName;
                    thumbUrl = "/storage/thumbs/" + thumbName;
                }

                processed.push({
                    fileName: originalName,
                    original: file.originalname,
                    fileSize: file.size,
                    mimeType: file.mimetype,
                    width: metadata.width || null,
                    height: metadata.height || null,
                    originalUrl,
                    thumbUrl,
                    cloudinary_public_id: cloudinaryPublicId,
                    cloudinary_thumb_public_id: cloudinaryThumbPublicId,
                    storage_provider: cloudinaryPublicId ? "cloudinary" : "local",
                    drive_file_id: null,
                    drive_folder_id: null,
                    drive_web_view_link: null,
                    drive_url: null,
                    drive_synced: false,
                    drive_error: null
                });
                if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
            }

            return res.status(200).json({
                sucesso: true,
                quantidade: processed.length,
                arquivo: processed[0],
                arquivos: processed
            });
        } catch (err) {
            for (const file of req.files || []) {
                if (file.path && fs.existsSync(file.path)) {
                    try { fs.unlinkSync(file.path); } catch (_) {}
                }
            }
            for (const item of processed) {
                if (item.storage_provider === "local") {
                    const originalFile = path.join(originalsDir, item.fileName);
                    const thumbFile = path.join(thumbsDir, path.basename(item.fileName, path.extname(item.fileName)) + ".webp");
                    try { if (fs.existsSync(originalFile)) fs.unlinkSync(originalFile); } catch (_) {}
                    try { if (fs.existsSync(thumbFile)) fs.unlinkSync(thumbFile); } catch (_) {}
                }
            }
            for (const publicId of cloudinaryCreated) {
                try { await cloudinaryStorage.destroy(publicId); } catch (_) {}
            }
            console.error("[Upload] Falha ao persistir imagem:", String(err.message || err).slice(0, 300));
            const status = err.status || (err.code === "CLOUDINARY_NOT_CONFIGURED" ? 503 : 500);
            return res.status(status).json({
                sucesso: false,
                mensagem: status === 503
                    ? err.message
                    : "Falha segura ao processar upload. Nenhuma imagem foi confirmada."
            });
        }
    });

    return router;
}

const router = createUploadRouter();
router.createUploadRouter = createUploadRouter;
module.exports = router;
