const express = require("express");
const multer = require("multer");
const sharp = require("sharp");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { v4: uuidv4 } = require("uuid");
const SyncQueue = require("../services/tratocapSyncQueue.service");
const productService = require("../services/productService");
const sellerListing = require("../services/seller/sellerListing.service");
const tratocapRouter = require("./tratocap");

const router = express.Router();
const storageRoot = path.join(__dirname, "../../storage");
const tempRoot = path.join(storageRoot, "tratocap", "temp");
const albumsRoot = path.join(storageRoot, "tratocap", "albums");
fs.mkdirSync(tempRoot, { recursive: true });
fs.mkdirSync(albumsRoot, { recursive: true });

const disk = multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, tempRoot),
    filename: (_req, file, callback) =>
        callback(null, uuidv4() + path.extname(file.originalname || ".jpg").toLowerCase())
});
const GENERATION_WINDOW_MS = 5 * 60 * 1000;
const GENERATION_LIMIT = 6;
const generationWindows = new Map();

function limitarGeracao(req, res, next) {
    const now = Date.now();
    const ip = String(req.ip || req.connection?.remoteAddress || "unknown");
    const window = generationWindows.get(ip);
    if (!window || now - window.startedAt >= GENERATION_WINDOW_MS) {
        generationWindows.set(ip, { startedAt: now, count: 1 });
        return next();
    }
    window.count += 1;
    if (window.count > GENERATION_LIMIT) {
        res.set("Retry-After", String(Math.ceil((GENERATION_WINDOW_MS - (now - window.startedAt)) / 1000)));
        return res.status(429).json({
            success: false,
            code: "GENERATION_RATE_LIMITED",
            error: "Muitas análises seguidas. Aguarde alguns minutos e tente novamente."
        });
    }
    return next();
}
const receivePhotos = multer({
    storage: disk,
    limits: { files: 30, fileSize: 25 * 1024 * 1024 },
    fileFilter: (_req, file, callback) => {
        if (/^image\/(jpeg|jpg|png|webp)$/i.test(file.mimetype || "")) return callback(null, true);
        return callback(new Error("Formato de imagem não permitido."));
    }
}).array("photos", 30);

function safeAlbumName(value) {
    return String(value || "Sem_Album")
        .trim()
        .replace(/[\\/:*?"<>|]/g, "_")
        .replace(/\.+$/g, "")
        .slice(0, 120) || "Sem_Album";
}

function discardTemp(files = []) {
    for (const file of files) {
        if (file?.path) {
            try { fs.unlinkSync(file.path); } catch (_) {}
        }
    }
}

function hashFile(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function humanizeMissing(review) {
    const entries = [
        ...(Array.isArray(review?.attributes?.pending) ? review.attributes.pending : []),
        ...(Array.isArray(review?.interview?.awaiting_confirmation) ? review.interview.awaiting_confirmation : [])
    ];
    const labels = entries.map(item => String(item?.name || item?.id || "").trim()).filter(Boolean);
    const questions = Array.isArray(review?.questions)
        ? review.questions.map(item => String(item?.question || item?.name || item?.attribute_id || "").trim()).filter(Boolean)
        : [];
    const blockers = Array.isArray(review?.blocked_by) ? review.blocked_by : [];
    return [...new Set([...labels, ...questions, ...blockers.map(value => String(value || "").trim()).filter(Boolean)])];
}

router.post("/generate-ad", limitarGeracao, (req, res, next) => {
    receivePhotos(req, res, error => {
        if (error) {
            discardTemp(req.files || []);
            const status = error.code === "LIMIT_FILE_SIZE" ? 413 :
                (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? 400 : 415);
            return res.status(status).json({
                success: false,
                code: error.code || "INVALID_IMAGE",
                error: status === 413 ? "Uma foto excede o limite de 25 MB." :
                    status === 400 ? "Envie até 30 fotos no campo photos." : error.message
            });
        }
        next();
    });
}, async (req, res) => {
    const files = Array.isArray(req.files) ? req.files : [];
    try {
        const album = safeAlbumName(req.body?.album);
        const observation = String(req.body?.observation || "").trim().slice(0, 4000);
        if (!files.length) {
            return res.status(400).json({ success: false, code: "NO_PHOTOS", error: "Envie ao menos uma foto no campo photos." });
        }

        const albumDir = path.join(albumsRoot, album);
        fs.mkdirSync(albumDir, { recursive: true });

        // Valida todas as imagens antes de gravar qualquer uma no álbum.
        const validated = [];
        for (const file of files) {
            const meta = await sharp(file.path).metadata();
            if (!["jpeg", "jpg", "png", "webp"].includes(String(meta.format || "").toLowerCase())) {
                return res.status(415).json({
                    success: false,
                    code: "INVALID_IMAGE",
                    error: "Uma das fotos não é JPEG, PNG ou WEBP válida."
                });
            }
            validated.push({ file, format: meta.format });
        }

        await SyncQueue.ensureSchema();
        let added = 0;
        const seenHashes = new Set();
        for (const entry of fs.readdirSync(albumDir).filter(name => /\.(jpe?g|png|webp)$/i.test(name))) {
            const fullPath = path.join(albumDir, entry);
            try {
                const sidecar = JSON.parse(fs.readFileSync(fullPath + ".json", "utf8"));
                if (sidecar.sha256) seenHashes.add(String(sidecar.sha256));
                else seenHashes.add(hashFile(fullPath));
            } catch (_) {
                try { seenHashes.add(hashFile(fullPath)); } catch (_) {}
            }
        }

        for (const { file, format } of validated) {
            const bytes = fs.readFileSync(file.path);
            const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
            if (seenHashes.has(sha256)) {
                try { fs.unlinkSync(file.path); } catch (_) {}
                continue;
            }

            const clientUuid = uuidv4();
            const ext = format === "jpeg" ? ".jpg" : "." + format;
            const fileName = clientUuid + ext;
            const target = path.join(albumDir, fileName);
            const receivedAt = new Date().toISOString();
            const mimeType = format === "jpeg" ? "image/jpeg" : "image/" + format;

            await SyncQueue.enqueue({
                client_uuid: clientUuid,
                sha256,
                album_name: album,
                file_name: fileName,
                mime_type: mimeType,
                destination: "product",
                note: observation,
                original_name: file.originalname || fileName,
                received_at: receivedAt,
                payload: bytes
            });

            fs.renameSync(file.path, target);
            fs.writeFileSync(target + ".json", JSON.stringify({
                album,
                destination: "product",
                note: observation,
                client_uuid: clientUuid,
                sha256,
                received_at: receivedAt,
                original_name: file.originalname || fileName,
                file_name: fileName,
                file_size: bytes.length,
                drive_sync_status: "pending"
            }, null, 2), "utf8");
            seenHashes.add(sha256);
            added += 1;
        }

        if (observation) {
            const notePath = path.join(albumDir, ".tratocap-observation.txt");
            fs.writeFileSync(notePath, observation, "utf8");
        }

        if (typeof tratocapRouter.importAlbums !== "function") {
            return res.status(503).json({
                success: false,
                code: "IMPORTER_UNAVAILABLE",
                error: "O importador de álbuns não está disponível nesta versão do TratoCore."
            });
        }

        if (typeof tratocapRouter.cancelarTimerDoAlbum === "function") tratocapRouter.cancelarTimerDoAlbum(album);
        const imported = await tratocapRouter.importAlbums(album);
        const markerPath = path.join(albumDir, ".tratocore-import.json");
        let marker = {};
        try { marker = JSON.parse(fs.readFileSync(markerPath, "utf8")); } catch (_) {}
        const productId = Number(marker.product_id || imported?.imported?.find(item => item.album === album)?.product_id || 0);
        if (!productId) {
            return res.status(422).json({
                success: false,
                code: "DRAFT_IMPORT_FAILED",
                error: imported?.skipped?.map(item => item.reason).filter(Boolean).join("; ") ||
                    "As fotos foram recebidas, mas ainda não foi possível montar o esboço."
            });
        }

        const product = await productService.getById(productId);
        if (!product) {
            return res.status(404).json({ success: false, code: "DRAFT_NOT_FOUND", error: "O esboço foi criado, mas não foi possível reabri-lo." });
        }
        if (observation && observation !== String(product.seller_observation || "").trim()) {
            await productService.update(productId, { seller_observation: observation });
        }

        // A importação já executa a preparação multifoto e guarda a análise,
        // categoria e pesquisa de preço. Reaproveita esses dados sem chamar
        // a análise visual e a pesquisa de preço uma segunda vez.
        const review = await sellerListing.buildReview({
            productId,
            sellerObservation: observation || product.seller_observation || "",
            skipAi: true,
            skipPrice: true
        });

        // Guarda título e descrição como conteúdo de rascunho para sobreviver ao refresh.
        // Em reenvios, conserva qualquer texto que o vendedor já tenha editado.
        const titleFromAlbum = album.replace(/[_-]+/g, " ").trim();
        const draftUpdates = {};
        if ((!product.title || product.title.trim() === titleFromAlbum) && review.title?.value) {
            draftUpdates.title = review.title.value;
        }
        if ((!product.description || product.description.trim() === observation) && review.description?.value) {
            draftUpdates.description = review.description.value;
        }
        if (Object.keys(draftUpdates).length) await productService.update(productId, draftUpdates);

        const missing = humanizeMissing(review);
        const result = {
            success: true,
            draft: true,
            published: false,
            product_id: productId,
            title: review.title?.value || product.title || "",
            description: review.description?.value || "",
            price: review.price?.value ?? null,
            price_is_suggestion: true,
            category_id: review.category?.id || null,
            category_name: review.category?.name || "",
            brand: review.identification?.brand || "",
            model: review.identification?.model || "",
            condition: review.seller?.condition || "",
            weight_g: null,
            height_cm: null,
            width_cm: null,
            length_cm: null,
            missing_attributes: missing,
            questions: Array.isArray(review.questions) ? review.questions : [],
            attributes: review.attributes || null,
            ready_for_review: missing.length === 0,
            continue_url: "/anuncio.html?id=" + encodeURIComponent(productId),
            message: "Esboço criado com as fotos. Confirme os dados e complete somente as pendências oficiais."
        };

        return res.json(result);
    } catch (error) {
        console.error("[TratoCap] Falha ao gerar esboço:", String(error.message || "").slice(0, 240));
        return res.status(error.status || 500).json({
            success: false,
            code: error.code || "DRAFT_GENERATION_FAILED",
            error: error.status ? error.message : "Não foi possível analisar as fotos e montar o esboço."
        });
    } finally {
        discardTemp(files);
    }
});

module.exports = router;
