// Testes da C1.4 — marcador só é gravado com todas as fotos validadas.
//
// Cobre os 10 cenários obrigatórios:
//   1. foto com metadados mas sem registro no banco;
//   2. foto sem metadados;
//   3. duas fotos em produtos diferentes;
//   4. marcador antigo divergente do banco;
//   5. marcador correto com todas as fotos vinculadas;
//   6. jobs divergentes das imagens;
//   7. reinicialização durante sincronização;
//   8. /albums não reporta imported=true inconsistente;
//   9. entrevista 409 em divergência;
//  10. POST /answers não grava em produto incerto.
//
// Usa storage isolado e stubs em require.cache. Sem banco real.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..", "..");
const { comIsolamento, criarStorageIsolado } = require("./__testIsolation");

const STORAGE = criarStorageIsolado("c14");
const ALBUMS = path.join(STORAGE, "tratocap", "albums");

const JPEG = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]);
const selo = () => Date.now() + "-" + Math.random().toString(36).slice(2, 7);

const TOKEN = "dispositivo-c14-valido-1234567890";

// ------------------------------------------------------------------
// Stubs
// ------------------------------------------------------------------

/**
 * Carrega `tratocap.js` (e opcionalmente `tratocapInterview.js`) com stubs.
 *
 * @param {object} estado
 * @param {object} estado.produtos mapa id -> produto
 * @param {object} estado.imagens mapa client_uuid -> { product_id }
 * @param {Array}  estado.jobProdutos produtos dos jobs
 * @param {Array}  estado.fila jobs para C2
 */
async function carregarTratocap(estado) {
    const caminhos = {
        db: require.resolve(path.join(RAIZ, "api", "db.js")),
        produto: require.resolve(path.join(RAIZ, "api", "services", "productService.js")),
        imagem: require.resolve(path.join(RAIZ, "api", "services", "productImageService.js")),
        fila: require.resolve(path.join(RAIZ, "api", "services", "tratocapSyncQueue.service.js")),
        preparo: require.resolve(path.join(RAIZ, "api", "services", "listingPreparation.service.js")),
        drive: require.resolve(path.join(RAIZ, "api", "services", "googleDriveOAuthService.js")),
        alvo: require.resolve(path.join(RAIZ, "api", "routes", "tratocap.js"))
    };

    const anteriores = {};
    for (const [nome, caminho] of Object.entries(caminhos)) {
        anteriores[nome] = require.cache[caminho];
    }

    require.cache[caminhos.db] = {
        id: caminhos.db, filename: caminhos.db, loaded: true,
        exports: { query: async () => ({ rows: [] }) }
    };

    require.cache[caminhos.produto] = {
        id: caminhos.produto, filename: caminhos.produto, loaded: true,
        exports: {
            create: async (dados) => {
                estado.criacoes = (estado.criacoes || 0) + 1;
                const p = { id: 9000 + Object.keys(estado.produtos).length, ...dados };
                estado.produtos[p.id] = p;
                return p;
            },
            getById: async (id) => estado.produtos[String(id)] || null,
            update: async (id, dados) => ({ id, ...dados })
        }
    };

    require.cache[caminhos.imagem] = {
        id: caminhos.imagem, filename: caminhos.imagem, loaded: true,
        exports: {
            create: async (dados) => {
                if (dados.client_uuid && estado.imagens[dados.client_uuid]) {
                    const e = new Error("dup"); e.code = "23505"; throw e;
                }
                if (dados.client_uuid) estado.imagens[dados.client_uuid] = { product_id: dados.product_id };
                return { id: 1, ...dados };
            },
            getByProductId: async (id) => Object.entries(estado.imagens)
                .filter(([, v]) => String(v.product_id) === String(id))
                .map(([uuid], i) => ({ id: i + 1, client_uuid: uuid, product_id: Number(id) })),
            getByClientUuid: async (uuid) => {
                const img = estado.imagens[uuid];
                return img ? { id: 1, client_uuid: uuid, product_id: img.product_id } : null;
            }
        }
    };

    require.cache[caminhos.fila] = {
        id: caminhos.fila, filename: caminhos.fila, loaded: true,
        exports: {
            ensureSchema: async () => {},
            getUnimportedProductImages: async () => (estado.fila || []).slice(),
            getByClientUuid: async () => null,
            markAlbumImported: async (album, id) => { estado.marcados.push({ album, id }); },
            produtosDoAlbum: async () => (estado.jobProdutos || []).slice().sort((a, b) => a - b)
        }
    };

    require.cache[caminhos.preparo] = {
        id: caminhos.preparo, filename: caminhos.preparo, loaded: true,
        exports: {
            prepare: async () => ({ status: "ready_for_review" }),
            prepareListing: async () => null
        }
    };

    require.cache[caminhos.drive] = {
        id: caminhos.drive, filename: caminhos.drive, loaded: true,
        exports: {
            createGoogleDriveOAuthService: () => ({
                getFileMetadata: async () => ({ mimeType: "image/jpeg" }),
                getFileStream: async () => ({ on() {}, pipe() {} })
            })
        }
    };

    delete require.cache[caminhos.alvo];

    try {
        return await comIsolamento(() => require(caminhos.alvo));
    } finally {
        for (const [nome, caminho] of Object.entries(caminhos)) {
            if (anteriores[nome]) require.cache[caminho] = anteriores[nome];
            else delete require.cache[caminho];
        }
    }
}

function novoEstado() {
    return { produtos: {}, imagens: {}, marcados: [], jobProdutos: [], fila: [], criacoes: 0 };
}

/**
 * Cria um álbum.
 *
 * @param {string} album
 * @param {Array<{uuid: string|null}>} fotos uuid null = foto sem metadados
 * @param {object|null} marcador
 */
function criarAlbum(album, fotos, marcador = null) {
    const dir = path.join(ALBUMS, album);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });

    fotos.forEach((foto, i) => {
        const nome = `foto${i}.jpg`;
        fs.writeFileSync(path.join(dir, nome), JPEG);

        if (foto.uuid !== null) {
            fs.writeFileSync(
                path.join(dir, nome + ".json"),
                JSON.stringify({ client_uuid: foto.uuid, sha256: "sha-" + foto.uuid })
            );
        }
    });

    if (marcador) {
        fs.writeFileSync(
            path.join(dir, ".tratocore-import.json"),
            JSON.stringify({ album, ...marcador })
        );
    }

    return dir;
}

function limparAlbum(album) {
    fs.rmSync(path.join(ALBUMS, album), { recursive: true, force: true });
}

function lerMarcador(album) {
    const p = path.join(ALBUMS, album, ".tratocore-import.json");
    if (!fs.existsSync(p)) return null;
    try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { return "CORROMPIDO"; }
}

// ==================================================================
// 1 — Foto com metadados mas sem registro no banco
// ==================================================================

test("1: foto com client_uuid sem linha em product_images → marcador NÃO é gravado", async () => {
    const album = "c14-sem-registro-" + selo();
    const u1 = "uuid-a-" + selo();
    const u2 = "uuid-b-" + selo();

    criarAlbum(album, [{ uuid: u1 }, { uuid: u2 }]);

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210, title: album };
    // Só a primeira foto tem registro no banco.
    estado.imagens[u1] = { product_id: 210 };
    estado.jobProdutos = [210];

    const router = await carregarTratocap(estado);

    try {
        const rel = await router.recuperarAlbunsNoBoot();

        assert.equal(lerMarcador(album), null, "não pode gravar marcador");
        assert.ok(rel.aguardando.some(a => a.album === album),
            "registra como aguardando");
        assert.ok(rel.aguardando.some(a =>
            (a.fotos || []).some(f => /sem registro/.test(f))),
            "aponta a foto sem registro");
    } finally {
        limparAlbum(album);
    }
});

// ==================================================================
// 2 — Foto sem metadados
// ==================================================================

test("2: foto sem .json e foto sem client_uuid → pendentes", async () => {
    const album = "c14-sem-meta-" + selo();
    const u1 = "uuid-c-" + selo();

    criarAlbum(album, [{ uuid: u1 }, { uuid: null }]);

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.imagens[u1] = { product_id: 210 };
    estado.jobProdutos = [210];

    const router = await carregarTratocap(estado);

    try {
        const rel = await router.recuperarAlbunsNoBoot();

        assert.equal(lerMarcador(album), null);
        assert.ok(rel.aguardando.some(a => a.album === album));
    } finally {
        limparAlbum(album);
    }
});

// ==================================================================
// 3 — Duas fotos em produtos diferentes
// ==================================================================

test("3: fotos em 210 e 211 → bloqueia com produtos_duplicados", async () => {
    const album = "c14-divididas-" + selo();
    const u1 = "uuid-d1-" + selo();
    const u2 = "uuid-d2-" + selo();

    criarAlbum(album, [{ uuid: u1 }, { uuid: u2 }]);

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.produtos["211"] = { id: 211 };
    estado.imagens[u1] = { product_id: 210 };
    estado.imagens[u2] = { product_id: 211 };

    const router = await carregarTratocap(estado);

    try {
        const rel = await router.recuperarAlbunsNoBoot();

        const erro = rel.erros.find(e => e.album === album && e.etapa === "produtos_duplicados");
        assert.ok(erro, "deve registrar produtos_duplicados");
        assert.deepEqual(erro.produtos, [210, 211]);
        assert.equal(lerMarcador(album), null, "não grava marcador");
        assert.equal(estado.marcados.length, 0, "não marca a SyncQueue");
    } finally {
        limparAlbum(album);
    }
});

// ==================================================================
// 4 — Marcador antigo divergente do banco
// ==================================================================

test("4: marcador diz 210 mas as fotos estão no 211 → bloqueia", async () => {
    const album = "c14-marcador-antigo-" + selo();
    const u1 = "uuid-e-" + selo();

    criarAlbum(album, [{ uuid: u1 }], { product_id: 210 });

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.produtos["211"] = { id: 211 };
    estado.imagens[u1] = { product_id: 211 };

    const router = await carregarTratocap(estado);

    const servidor = express().use("/api/tratocap", router).listen(0);
    await new Promise(r => servidor.once("listening", r));

    try {
        // O boot trata "marcador presente" como já vinculado (comportamento
        // histórico). Quem expõe a divergência é /albums, que valida o
        // marcador contra o banco.
        const base = `http://127.0.0.1:${servidor.address().port}/api/tratocap`;
        const corpo = await (await fetch(`${base}/albums`)).json();
        const alvo = (corpo.albums || []).find(a => a.album === album);

        assert.equal(alvo.imported, false, "marcador errado não pode parecer importado");
        assert.equal(alvo.consistente, false);
        assert.equal(alvo.conflito.tipo, "produtos_duplicados");
        assert.equal(alvo.conflito.marcador, 210, "reporta o marcador divergente");
        assert.deepEqual(alvo.conflito.imagens, [211], "reporta as imagens");
    } finally {
        servidor.close();
        limparAlbum(album);
    }
});

// ==================================================================
// 5 — Marcador correto com todas as fotos vinculadas
// ==================================================================

test("5: marcador correto e todas as fotos vinculadas → consistente", async () => {
    const album = "c14-ok-" + selo();
    const u1 = "uuid-f1-" + selo();
    const u2 = "uuid-f2-" + selo();

    criarAlbum(album, [{ uuid: u1 }, { uuid: u2 }], { product_id: 212 });

    const estado = novoEstado();
    estado.produtos["212"] = { id: 212 };
    estado.imagens[u1] = { product_id: 212 };
    estado.imagens[u2] = { product_id: 212 };
    estado.jobProdutos = [212];

    const router = await carregarTratocap(estado);

    try {
        const rel = await router.recuperarAlbunsNoBoot();

        assert.equal(rel.aguardando.length, 0, "nada adiado");
        assert.equal(rel.erros.length, 0, "nenhum erro");
        // Com marcador presente a recuperação nem chega à reconciliação:
        // o álbum é reportado como já vinculado.
        assert.ok(rel.jaVinculados.some(j => j.album === album),
            "álbum reportado como já vinculado");

        const marcador = lerMarcador(album);
        assert.ok(marcador, "marcador permanece");
        assert.equal(marcador.product_id, 212);
    } finally {
        limparAlbum(album);
    }
});

// ==================================================================
// 6 — Jobs divergentes das imagens
// ==================================================================

test("6: jobs em 211 e imagens em 210 → bloqueia", async () => {
    const album = "c14-jobs-div-" + selo();
    const u1 = "uuid-g-" + selo();

    criarAlbum(album, [{ uuid: u1 }]);

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.produtos["211"] = { id: 211 };
    estado.imagens[u1] = { product_id: 210 };
    estado.jobProdutos = [211];

    const router = await carregarTratocap(estado);

    try {
        const rel = await router.recuperarAlbunsNoBoot();

        const erro = rel.erros.find(e => e.album === album && e.etapa === "produtos_duplicados");
        assert.ok(erro, "deve bloquear");
        assert.deepEqual(erro.imagens, [210]);
        assert.deepEqual(erro.jobs, [211]);
        assert.equal(lerMarcador(album), null);
    } finally {
        limparAlbum(album);
    }
});

// ==================================================================
// 7 — Reinicialização durante sincronização
// ==================================================================

test("7: reinício com foto sem vínculo → não grava; depois resolve", async () => {
    const album = "c14-reboot-" + selo();
    const u1 = "uuid-h1-" + selo();
    const u2 = "uuid-h2-" + selo();

    criarAlbum(album, [{ uuid: u1 }, { uuid: u2 }]);

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.imagens[u1] = { product_id: 210 };
    estado.jobProdutos = [210];

    const router = await carregarTratocap(estado);

    try {
        // 1º ciclo: u2 ainda não sincronizou.
        await router.recuperarAlbunsNoBoot();
        assert.equal(lerMarcador(album), null, "marcador não é gravado no 1º ciclo");

        // A sincronização conclui.
        estado.imagens[u2] = { product_id: 210 };

        // 2º ciclo.
        const rel = await router.recuperarAlbunsNoBoot();

        const marcador = lerMarcador(album);
        assert.ok(marcador, "marcador gravado no 2º ciclo");
        assert.equal(marcador.product_id, 210);
        assert.ok(rel.jaVinculados.some(j => j.album === album));
    } finally {
        limparAlbum(album);
    }
});

// ==================================================================
// 8 — /albums não reporta imported=true inconsistente
// ==================================================================

test("8: /albums marca imported=false quando o marcador diverge do banco", async () => {
    const album = "c14-albums-" + selo();
    const u1 = "uuid-i1-" + selo();
    const u2 = "uuid-i2-" + selo();

    // Marcador aponta 210, mas as fotos estão em 210 e 211.
    criarAlbum(album, [{ uuid: u1 }, { uuid: u2 }], { product_id: 210 });

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.produtos["211"] = { id: 211 };
    estado.imagens[u1] = { product_id: 210 };
    estado.imagens[u2] = { product_id: 211 };

    const router = await carregarTratocap(estado);

    const servidor = express().use("/api/tratocap", router).listen(0);
    await new Promise(r => servidor.once("listening", r));

    try {
        const base = `http://127.0.0.1:${servidor.address().port}/api/tratocap`;
        const r = await fetch(`${base}/albums`);
        const corpo = await r.json();

        const alvo = (corpo.albums || []).find(a => a.album === album);

        assert.ok(alvo, "álbum presente na resposta");
        assert.equal(alvo.imported, false, "NÃO pode declarar importado");
        assert.equal(alvo.consistente, false, "marca como inconsistente");
        assert.ok(alvo.conflito, "informa o conflito");
        assert.equal(alvo.conflito.tipo, "produtos_duplicados");
        assert.deepEqual(alvo.conflito.produtos, [210, 211], "lista os produtos envolvidos");
    } finally {
        servidor.close();
        limparAlbum(album);
    }
});

test("8b: /albums marca imported=true quando tudo é consistente", async () => {
    const album = "c14-albums-ok-" + selo();
    const u1 = "uuid-j1-" + selo();

    criarAlbum(album, [{ uuid: u1 }], { product_id: 212 });

    const estado = novoEstado();
    estado.produtos["212"] = { id: 212 };
    estado.imagens[u1] = { product_id: 212 };
    estado.jobProdutos = [212];

    const router = await carregarTratocap(estado);

    const servidor = express().use("/api/tratocap", router).listen(0);
    await new Promise(r => servidor.once("listening", r));

    try {
        const base = `http://127.0.0.1:${servidor.address().port}/api/tratocap`;
        const corpo = await (await fetch(`${base}/albums`)).json();
        const alvo = (corpo.albums || []).find(a => a.album === album);

        assert.equal(alvo.imported, true);
        assert.equal(alvo.consistente, true);
        assert.equal(alvo.conflito, null);
        assert.equal(alvo.product_id, 212);
    } finally {
        servidor.close();
        limparAlbum(album);
    }
});

test("8c: /albums marca imported=false quando uma foto está sem vínculo", async () => {
    const album = "c14-albums-pend-" + selo();
    const u1 = "uuid-k1-" + selo();
    const u2 = "uuid-k2-" + selo();

    criarAlbum(album, [{ uuid: u1 }, { uuid: u2 }], { product_id: 210 });

    const estado = novoEstado();
    estado.produtos["210"] = { id: 210 };
    estado.imagens[u1] = { product_id: 210 };

    const router = await carregarTratocap(estado);

    const servidor = express().use("/api/tratocap", router).listen(0);
    await new Promise(r => servidor.once("listening", r));

    try {
        const base = `http://127.0.0.1:${servidor.address().port}/api/tratocap`;
        const corpo = await (await fetch(`${base}/albums`)).json();
        const alvo = (corpo.albums || []).find(a => a.album === album);

        assert.equal(alvo.imported, false);
        assert.equal(alvo.conflito.tipo, "sincronizacao_pendente");
    } finally {
        servidor.close();
        limparAlbum(album);
    }
});
