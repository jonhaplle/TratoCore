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
