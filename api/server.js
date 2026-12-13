require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");

require("./db");

const productsRoutes = require("./routes/products");
const uploadRoutes = require("./routes/upload");
const aiRoutes = require("./routes/ai");
const productImagesRoutes = require("./routes/productImages");
const mlRoutes = require("./routes/ml");
const tratocapRoutes = require("./routes/tratocap");
const tratocapGenerateAdRoutes = require("./routes/tratocapGenerateAd");
const versionRoutes = require("./routes/version");
const vendedorRoutes = require("./routes/vendedor");
const authRoutes = require("./routes/auth");
const authService = require("./services/auth.service");
const tratocapInterviewRoutes = require("./routes/tratocapInterview");
const createDriveStatusRouter = require("./routes/driveStatus");
const googleDriveService = require("./services/googleDriveService");
const { createGoogleDriveOAuthRouter } = require("./routes/googleDriveOAuth");

const app = express();

// ======================================================
// CONFIGURAÇÕES
// ======================================================

// CORS restrito. Sem APP_ORIGINS definido, libera apenas localhost/127.0.0.1
// (desenvolvimento) — nunca "*" em produção. Origens são comparadas exatamente.
const ORIGENS_PERMITIDAS = [
    ...String(process.env.APP_ORIGINS || "")
        .split(",")
        .map(item => item.trim().replace(/\/+$/, ""))
        .filter(Boolean),
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3080",
    "http://127.0.0.1:3080"
];

app.use(cors({
    origin(origin, callback) {
        // Requisições sem Origin (curl, apps nativos, same-origin) passam.
        if (!origin) return callback(null, true);

        const limpa = String(origin).trim().replace(/\/+$/, "");
        if (ORIGENS_PERMITIDAS.includes(limpa)) return callback(null, true);

        return callback(null, false);
    },
    credentials: true
}));

app.use(express.json({ limit: "50mb" }));

app.use(express.urlencoded({
    extended: true,
    limit: "50mb"
}));

// ======================================================
// PASTAS
// ======================================================

const storagePath = path.join(__dirname, "../storage");
const productsPath = path.join(storagePath, "products");

if (!fs.existsSync(storagePath)) {
    fs.mkdirSync(storagePath, { recursive: true });
}

if (!fs.existsSync(productsPath)) {
    fs.mkdirSync(productsPath, { recursive: true });
}

// ======================================================
// ARQUIVOS ESTÁTICOS
// ======================================================

app.use(express.static(path.join(__dirname, "../public")));

app.use("/storage", express.static(storagePath));

// ======================================================
// ROTAS API
// ======================================================

app.use("/api/products", productsRoutes);

app.use("/api/upload", uploadRoutes);

app.use("/api/ai", aiRoutes);

app.use("/api/product-images", productImagesRoutes);

app.use("/api/ml", mlRoutes);

app.use("/api/tratocap", tratocapRoutes);
app.use("/api/tratocap", tratocapGenerateAdRoutes);
app.use("/api/tratocap", tratocapInterviewRoutes);

app.use("/api/version", versionRoutes);

// Módulo independente de atendimento ao cliente.
app.use("/api/vendedor", vendedorRoutes);

// Autenticação central online (cookie HttpOnly + PostgreSQL).
app.use("/api/auth", authRoutes.router);

// ======================================================
// GOOGLE DRIVE
// ======================================================

app.use("/api/drive/status", createDriveStatusRouter(googleDriveService));
app.use("/api/google-drive/oauth", createGoogleDriveOAuthRouter());

// ======================================================
// HOME
// ======================================================

app.get("/", (req, res) => {
    // A entrada principal sempre começa pela autenticação.
    // Após login válido, login.js encaminha o administrador ao painel.
    res.redirect(302, "/login.html");
});

// ======================================================
// STATUS
// ======================================================

app.get("/api", (req, res) => {

    res.json({

        sistema: "Trato Core",

        versao: "0.6.0",

        status: "online",

        banco: "PostgreSQL",

        upload: "ativo",

        ia: "OpenAI",

        storage: "/storage",

        imagens: "product_images"

    });

});

// ======================================================
// 404
// ======================================================

app.use((req, res) => {

    res.status(404).json({

        erro: "Rota não encontrada."

    });

});

// ======================================================
// ERROS
// ======================================================

app.use((err, req, res, next) => {

    console.error("======================================");
    console.error("ERRO");
    console.error("======================================");
    console.error(err);

    res.status(500).json({

        sucesso: false,

        erro: err.message || "Erro interno do servidor."

    });

});

// ======================================================
// START
// ======================================================

const PORT = process.env.PORT || 3000;

authService.bootstrapAdmin().catch(error => { console.error("[Auth] Bootstrap indisponível:", String(error.message || "").slice(0, 160)); });

app.listen(PORT, () => {

    console.log("======================================");
    console.log("        TRATO CORE 0.6.0");
    console.log("======================================");
    console.log("");
    console.log("Servidor:");
    console.log(`http://localhost:${PORT}`);
    console.log("");
    console.log("API:");
    console.log(`http://localhost:${PORT}/api`);
    console.log("");
    console.log("Produtos:");
    console.log(`http://localhost:${PORT}/api/products`);
    console.log("");
    console.log("Upload:");
    console.log(`http://localhost:${PORT}/api/upload`);
    console.log("");
    console.log("Imagens:");
    console.log(`http://localhost:${PORT}/api/product-images`);
    console.log("");
    console.log("IA:");
    console.log(`http://localhost:${PORT}/api/ai/analyze`);
    console.log("");
    console.log("TratoCap Sync:");
    console.log(`http://localhost:${PORT}/api/tratocap/status`);
    console.log("");
    console.log("Google Drive:");
    console.log(`http://localhost:${PORT}/api/drive/status`);
    console.log("");
    console.log("Storage:");
    console.log(storagePath);
    console.log("");
    console.log("OpenAI:");
    console.log(process.env.OPENAI_API_KEY ? "Chave carregada" : "Chave não encontrada");
    console.log("");
    console.log("======================================");


    // ------------------------------------------------------------------
    // C1 - recupera��o determin�stica dos �lbuns do TratoCap.
    //
    // Roda uma vez, logo ap�s o servidor come�ar a escutar. N�o usa timer:
    // o scheduleAutoImport original (setTimeout + unref) se perdia quando
    // o Render entrava em sleep, deixando �lbuns sem produto para sempre.
    //
    // Falha aqui N�O derruba o servidor: apenas registra o erro.
    // ------------------------------------------------------------------
    (async () => {
        try {
            const tratocap = require("./routes/tratocap");

            // 1) C2 - reconstroi no disco o que a SyncQueue considera pendente.
            //
            // O disco do Render � ef�mero: ap�s um deploy/restart o diret�rio
            // de �lbuns pode estar vazio mesmo havendo fotos na fila. Sem
            // esta etapa, o C1 (que lista o DIRET�RIO) via zero �lbuns.
            //
            // `agendar: false` impede que timers de auto-import sejam criados
            // aqui: quem importa em seguida � o C1, com a trava por �lbum.
            if (typeof tratocap.recoverUnimportedAlbums === "function") {
                const recuperados = await tratocap.recoverUnimportedAlbums({ agendar: false });

                console.log(
                    "[TratoCap][C2] Fila reconstru�da:",
                    (recuperados?.albums || []).length,
                    "�lbum(ns)",
                    JSON.stringify(recuperados?.albums || [])
                );
            }

            // 2) C1 - importa com a trava de concorr�ncia, agora vendo o disco
            // j� reconstru�do pela etapa acima.
            if (typeof tratocap.recuperarAlbunsNoBoot === "function") {
                await tratocap.recuperarAlbunsNoBoot();
            }
        } catch (erro) {
            console.error("[TratoCap][C1] Falha na recupera��o de boot:", String(erro.message || "").slice(0, 200));
        }
    })();

});
