const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");

const { comIsolamento } = require("../../routes/__testIsolation");

const servicePath = require.resolve("./identificationVendedor.service");

/**
 * Carrega o serviço com stubs, dentro da seção crítica global.
 *
 * `Module._load` é do processo inteiro. Sem o mutex, outro arquivo de teste
 * que também troca `Module._load` (ou `require.cache`) ao mesmo tempo faz
 * este `require` receber módulos errados — aparecia como timeout.
 *
 * O mutex é por processo; em execução paralela cada arquivo tem seu próprio
 * processo e o custo é desprezível.
 */
async function loadWith(stubs = {}) {
    return comIsolamento(() => {
        const originalLoad = Module._load;
        delete require.cache[servicePath];

        Module._load = function (request, parent, isMain) {
            if (parent?.filename === servicePath && Object.hasOwn(stubs, request)) {
                return stubs[request];
            }
            return originalLoad.call(this, request, parent, isMain);
        };

        try {
            return require(servicePath);
        } finally {
            Module._load = originalLoad;
        }
    });
}

// ------------------------------------------------------------------
// Diretórios temporários criados por `sampleImage()`.
//
// Antes, cada chamada deixava um diretório em `os.tmpdir()` para sempre.
// Numa sequência longa de execuções isso acumulava milhares de pastas e
// degradava `mkdtempSync`.
//
// A limpeza é restrita:
//   - só os diretórios que ESTE arquivo criou;
//   - só se o nome usar o prefixo exclusivo "tratocore-test-";
//   - só se o caminho estiver dentro de `os.tmpdir()`.
// Nada fora disso é removido.
// ------------------------------------------------------------------
const PREFIXO_TEMPORARIO = "tratocore-test-";
const diretoriosTemporarios = [];

function removerTemporarios() {
    const raizTemporaria = path.resolve(os.tmpdir());

    for (const dir of diretoriosTemporarios.splice(0)) {
        try {
            const resolvido = path.resolve(dir);
            const nome = path.basename(resolvido);

            // Segurança: pertence ao tmp do sistema e ao prefixo exclusivo.
            if (!resolvido.startsWith(raizTemporaria + path.sep)) continue;
            if (!nome.startsWith(PREFIXO_TEMPORARIO)) continue;

            fs.rmSync(resolvido, { recursive: true, force: true });
        } catch (_) {
            // Falha ao remover não pode quebrar o arquivo de teste.
        }
    }
}

// Roda mesmo quando algum `test` falha: `after` é do arquivo, não do caso.
test.after(removerTemporarios);

function sampleImage() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIXO_TEMPORARIO));
    diretoriosTemporarios.push(dir);

    const file = path.join(dir, "foto.jpg");
    fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    return file;
}

test("estado nunca é deduzido sem declaração do vendedor", async () => {
    const service = await loadWith({
        "../local-ai.service": {
            async analisarImagem() {
                return {
                    product_type: "Celular",
                    identification: { brand: "Samsung", model: "Galaxy A15", condition: "" },
                    facts: ["Tela grande"],
                    confidence: { score: 82, level: "MEDIUM" }
                };
            }
        }
    });

    const result = await service.identify({
        images: [{ original_url: sampleImage() }],
        sellerObservation: ""
    });

    assert.equal(result.seller.condition, "");
    assert.ok(result.questions.some(question => question.field === "condition"));
});

test("observação do vendedor define estado, acessórios e defeitos", async () => {
    const service = await loadWith({
        "../local-ai.service": {
            async analisarImagem() {
                throw new Error("IA fora do ar");
            }
        }
    });

    const result = await service.identify({
        images: [],
        sellerObservation: "Samsung Galaxy A15 128GB, usado, funciona, acompanha carregador, tem risco na tela"
    });

    assert.equal(result.seller.condition, "used");
    assert.equal(result.seller.working, true);
    assert.deepEqual(result.seller.accessories, ["Carregador"]);
    assert.ok(result.seller.defects.includes("Risco"));
    assert.equal(result.identification.capacity, "128GB");
    assert.equal(result.ai.ok, false);
    assert.ok(result.warnings.some(text => /IA não respondeu/.test(text)));
});

test("capacidade só aparece como hipótese quando não há evidência", async () => {
    const service = await loadWith({
        "../local-ai.service": {
            async analisarImagem() {
                return {
                    identification: { brand: "Samsung", model: "Galaxy A15" },
                    facts: ["Ecrã grande"],
                    confidence: { score: 40, level: "LOW" }
                };
            }
        }
    });

    const result = await service.identify({
        images: [{ original_url: sampleImage() }],
        sellerObservation: ""
    });

    assert.equal(result.identification.capacity, "");
    assert.ok(
        result.hypotheses.some(item => item.field === "model")
        || result.evidence.some(item => item.field === "observacao") === false
    );
});

test("fatos da IA não viram condição, acessórios ou funcionamento", async () => {
    const service = await loadWith({
        "../local-ai.service": {
            async analisarImagem() {
                return {
                    identification: { brand: "Samsung", model: "Galaxy A15", condition: "new" },
                    facts: ["Acompanha carregador original", "Funcionando perfeitamente"],
                    confidence: { score: 90, level: "HIGH" }
                };
            }
        }
    });

    const result = await service.identify({
        images: [{ original_url: sampleImage() }],
        sellerObservation: ""
    });

    assert.equal(result.seller.condition, "");
    assert.deepEqual(result.seller.accessories, []);
    assert.equal(result.seller.working, null);
});

test("observação com 'nunca usado' declara produto novo", async () => {
    const service = await loadWith({
        "../local-ai.service": { async analisarImagem() { throw new Error("sem IA"); } }
    });

    const result = await service.identify({
        sellerObservation: "iPhone 13 lacrado, nunca usado"
    });

    assert.equal(result.seller.condition, "new");
});

test("declaração de usado prevalece sobre 'sem uso'", async () => {
    const service = await loadWith({
        "../local-ai.service": { async analisarImagem() { throw new Error("sem IA"); } }
    });

    const result = await service.identify({
        sellerObservation: "Produto usado, mas sem uso nos últimos meses"
    });

    assert.equal(result.seller.condition, "used");
});

test("falha do Gemini não conta imagem como analisada", async () => {
    const service = await loadWith({
        "../geminiHealth.service": { async isAvailable() { return false; } },
        "../localVision.service": {
            isEnabled() { return false; },
            async analyzeImage() { throw new Error("visão local desativada no teste"); }
        },
        "../local-ai.service": {
            async analisarImagem() { throw new Error("não deveria chamar Gemini"); }
        }
    });

    const result = await service.identify({
        images: [{ original_url: sampleImage() }]
    });

    assert.equal(result.images.supplied, 1);
    assert.equal(result.images.loaded, 1);
    assert.equal(result.images.delivered_to_ai, 0);
    assert.equal(result.images.analyzed, 0);
    assert.equal(result.ai.ok, false);
    assert.match(result.ai.error, /Gemini/i);
});

test("imagem existente somente no Drive é baixada e analisada", async () => {
    let caminhoAnalisado = null;
    const service = await loadWith({
        "../geminiHealth.service": { async isAvailable() { return true; } },
        "../local-ai.service": {
            async analisarImagem(filePath) {
                caminhoAnalisado = filePath;
                assert.equal(fs.existsSync(filePath), true, "arquivo temporário deve existir durante a análise");
                return {
                    identification: { brand: "Infinix", model: "Smart 9" },
                    facts: ["Foto lida do Drive"],
                    confidence: { score: 80, level: "HIGH" }
                };
            }
        },
        "../ml/picture.service": {
            async getDriveFileStream() {
                throw new Error("o teste deve injetar a leitura do Drive");
            }
        }
    });

    const result = await service.identify({
        images: [{
            original_url: "https://tratocore.invalid/api/product-images/drive/drive-only-1",
            drive_file_id: "drive-only-1",
            file_name: "foto.jpg"
        }],
        dependencies: {
            async getDriveFileStream(fileId) {
                assert.equal(fileId, "drive-only-1");
                return Readable.from([Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
            }
        }
    });

    assert.equal(result.images.supplied, 1);
    assert.equal(result.images.analyzed, 1);
    assert.equal(result.ai.ok, true);
    assert.equal(result.identification.brand, "Infinix");
    assert.ok(caminhoAnalisado);
    assert.equal(fs.existsSync(caminhoAnalisado), false, "temporário deve ser removido após a análise");
});

test("as três fotos são enviadas à IA e os resultados são consolidados", async () => {
    const chamadas = [];
    const service = await loadWith({
        "../geminiHealth.service": { async isAvailable() { return true; } },
        "../local-ai.service": {
            async analisarImagem(filePath) {
                chamadas.push(filePath);
                const indice = chamadas.length;
                return {
                    identification: {
                        brand: indice === 1 ? "SONY" : "",
                        model: indice === 2 ? "PlayStation 3" : "",
                        version: indice === 3 ? "Slim" : ""
                    },
                    facts: [`foto ${indice}`],
                    confidence: { score: 70 + indice, level: "MEDIUM" }
                };
            }
        }
    });

    const result = await service.identify({
        images: [
            { original_url: sampleImage() },
            { original_url: sampleImage() },
            { original_url: sampleImage() }
        ]
    });

    assert.equal(chamadas.length, 3, "cada foto deve chegar à IA");
    assert.equal(result.images.supplied, 3);
    assert.equal(result.images.loaded, 3);
    assert.equal(result.images.analyzed, 3);
    assert.equal(result.images.delivered_to_ai, 3);
    assert.equal(result.ai.ok, true);
    assert.equal(result.identification.brand, "SONY");
    assert.equal(result.identification.model, "PlayStation 3");
    assert.equal(result.identification.version, "Slim");
});

test("caminho local com drive_file_id não chama o Drive", async () => {
    let driveCalls = 0;
    const service = await loadWith({
        "../geminiHealth.service": { async isAvailable() { return true; } },
        "../local-ai.service": {
            async analisarImagem() {
                return { identification: { brand: "SONY" }, facts: [], confidence: { score: 80, level: "HIGH" } };
            }
        }
    });

    const result = await service.identify({
        images: [{
            original_url: sampleImage(),
            drive_file_id: "drive-presente-mas-local-existe"
        }],
        dependencies: {
            async getDriveFileStream() { driveCalls += 1; throw new Error("não deveria chamar o Drive"); }
        }
    });

    assert.equal(driveCalls, 0);
    assert.equal(result.images.supplied, 1);
    assert.equal(result.images.loaded, 1);
    assert.equal(result.images.analyzed, 1);
    assert.deepEqual(result.images.loaded_by_source, { local: 1, drive: 0 });
    assert.deepEqual(result.images.analyzed_by_source, { local: 1, drive: 0 });
});

test("Drive sem autorização não conta como imagem analisada", async () => {
    const service = await loadWith({});

    const result = await service.identify({
        images: [{ drive_file_id: "drive-sem-auth", file_name: "foto.jpg" }],
        dependencies: {
            async getDriveFileStream() {
                throw new Error("Google OAuth authorization is required.");
            }
        }
    });

    assert.equal(result.images.supplied, 1);
    assert.equal(result.images.loaded, 0);
    assert.equal(result.images.delivered_to_ai, 0);
    assert.equal(result.images.analyzed, 0);
    assert.equal(result.ai.ok, false);
    assert.ok(result.warnings.some(text => /Google Drive/.test(text)));
    assert.ok(result.warnings.some(text => /Não recebi as fotos/.test(text)));
});

test("fontes local e Drive são contabilizadas separadamente", async () => {
    const chamadas = [];
    const service = await loadWith({
        "../geminiHealth.service": { async isAvailable() { return true; } },
        "../local-ai.service": {
            async analisarImagem() {
                chamadas.push("ai");
                return { identification: { brand: "SONY" }, facts: [], confidence: { score: 80, level: "HIGH" } };
            }
        }
    });

    const result = await service.identify({
        images: [
            { original_url: sampleImage() },
            { drive_file_id: "drive-misto", file_name: "drive.jpg" }
        ],
        dependencies: {
            async getDriveFileStream() {
                return Readable.from([Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
            }
        }
    });

    assert.equal(chamadas.length, 2);
    assert.equal(result.images.supplied, 2);
    assert.equal(result.images.loaded, 2);
    assert.equal(result.images.delivered_to_ai, 2);
    assert.equal(result.images.analyzed, 2);
    assert.deepEqual(result.images.loaded_by_source, { local: 1, drive: 1 });
    assert.deepEqual(result.images.analyzed_by_source, { local: 1, drive: 1 });
});

async function identifyWithAnalyses(analyses, options = {}) {
    let index = 0;
    const service = await loadWith({
        "../geminiHealth.service": { async isAvailable() { return true; } },
        "../local-ai.service": {
            async analisarImagem() {
                const analysis = analyses[Math.min(index, analyses.length - 1)];
                index += 1;
                return analysis;
            }
        }
    });

    return service.identify({
        images: analyses.map(() => ({ original_url: sampleImage() })),
        sellerObservation: options.sellerObservation || ""
    });
}

test("três fotos concordantes não geram conflito", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY", model: "PlayStation 3", version: "Slim" }, confidence: { score: 80, level: "HIGH" } },
        { identification: { brand: "SONY", model: "PlayStation 3", version: "Slim" }, confidence: { score: 75, level: "MEDIUM" } },
        { identification: { brand: "SONY", model: "PlayStation 3", version: "Slim" }, confidence: { score: 85, level: "HIGH" } }
    ]);

    assert.equal(result.identification.brand, "SONY");
    assert.equal(result.identification.model, "PlayStation 3");
    assert.equal(result.identification.version, "Slim");
    assert.deepEqual(result.identification.conflicts, []);
});

test("marcas conflitantes não escolhem silenciosamente a primeira", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY" } },
        { identification: { brand: "Samsung" } },
        { identification: { brand: "SONY" } }
    ]);

    assert.equal(result.identification.brand, "");
    assert.ok(result.identification.conflicts.some(item => item.field === "brand"));
    assert.ok(result.questions.some(item => item.attribute_id === "BRAND" && item.source === "photo_conflict"));
    assert.ok(result.warnings.some(item => /divergem/.test(item)));
});

test("modelos conflitantes geram pendência de confirmação", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY", model: "PlayStation 3" } },
        { identification: { brand: "SONY", model: "PlayStation 4" } },
        { identification: { brand: "SONY", model: "PlayStation 3" } }
    ]);

    assert.equal(result.identification.model, "");
    assert.ok(result.identification.conflicts.some(item => item.field === "model"));
    assert.ok(result.questions.some(item => item.attribute_id === "MODEL"));
});

test("versões conflitantes geram pendência de confirmação", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY", model: "PlayStation 3", version: "Slim" } },
        { identification: { brand: "SONY", model: "PlayStation 3", version: "Super Slim" } },
        { identification: { brand: "SONY", model: "PlayStation 3", version: "Slim" } }
    ]);

    assert.equal(result.identification.version, "");
    assert.ok(result.identification.conflicts.some(item => item.field === "version"));
    assert.ok(result.questions.some(item => item.attribute_id === "VERSION"));
});

test("capacidade e cor conflitantes não são escolhidas automaticamente", async () => {
    const result = await identifyWithAnalyses([
        { identification: { capacity: "120 GB", color: "preto" } },
        { identification: { capacity: "320 GB", color: "branco" } }
    ]);

    assert.equal(result.identification.capacity, "");
    assert.equal(result.identification.color, "");
    assert.ok(result.identification.conflicts.some(item => item.field === "capacity"));
    assert.ok(result.identification.conflicts.some(item => item.field === "color"));
    assert.ok(result.questions.some(item => item.attribute_id === "CAPACITY"));
    assert.ok(result.questions.some(item => item.attribute_id === "COLOR"));
});

test("informação presente em apenas uma foto é aceita sem conflito", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY" } },
        { identification: { model: "PlayStation 3" } },
        { identification: { color: "preto" } }
    ]);

    assert.equal(result.identification.brand, "SONY");
    assert.equal(result.identification.model, "PlayStation 3");
    assert.equal(result.identification.color, "preto");
    assert.deepEqual(result.identification.conflicts, []);
});

test("valores equivalentes não geram falso conflito", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY", model: "PlayStation 3" } },
        { identification: { brand: "sony", model: "playstation 3" } },
        { identification: { brand: " SONY ", model: "PLAYSTATION 3" } }
    ]);

    assert.equal(result.identification.brand, "SONY");
    assert.equal(result.identification.model, "PlayStation 3");
    assert.deepEqual(result.identification.conflicts, []);
});

test("declaração explícita do vendedor é preservada em conflito visual", async () => {
    const result = await identifyWithAnalyses([
        { identification: { brand: "SONY" } },
        { identification: { brand: "Samsung" } }
    ], { sellerObservation: "marca: SONY" });

    assert.equal(result.identification.brand, "SONY");
    assert.deepEqual(result.identification.conflicts, []);
});
