// Testes do painel de pareamento usando a sessão HttpOnly do TratoCore.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..", "..");
const pub = (n) => fs.readFileSync(path.join(RAIZ, "public", n), "utf8");
const HTML = pub("pareamento.html");
const JS = pub("pareamento.js");
const ROTAS = fs.readFileSync(path.join(RAIZ, "api", "routes", "tratocapInterview.js"), "utf8");

test("painel não solicita nem transmite chave administrativa", () => {
    assert.doesNotMatch(HTML, /adminKey|Chave administrativa/);
    assert.doesNotMatch(JS, /TRATO_VENDEDOR_ADMIN_KEY|Authorization|Bearer|adminKey/);
});

test("painel usa cookie de sessão same-origin", () => {
    assert.match(JS, /credentials:\s*"same-origin"/);
    assert.match(JS, /cache:\s*"no-store"/);
    assert.match(HTML, /sessao\.js/);
});

test("rotas administrativas validam sessão HttpOnly e papel admin", () => {
    assert.match(ROTAS, /async function requireAdmin\(req, res, next\)/);
    assert.match(ROTAS, /auth\.verifySession\(auth\.getSessionToken\(req\)\)/);
    assert.match(ROTAS, /usuario\.role !== "admin"/);
    assert.match(ROTAS, /router\.post\("\/devices\/pairing-code", requireAdmin/);
    assert.match(ROTAS, /router\.get\("\/devices", requireAdmin/);
    assert.match(ROTAS, /router\.delete\("\/devices\/:id", requireAdmin/);
});

test("painel continua usando somente as rotas existentes de dispositivos", () => {
    for (const rota of [
        "/api/tratocap/devices/pairing-code",
        "/api/tratocap/devices",
        "/api/tratocap/devices/"
    ]) assert.ok(JS.includes(rota), "rota ausente: " + rota);
    assert.doesNotMatch(JS, /\/api\/auth\/bootstrap/);
});

test("código de pareamento continua validado como oito dígitos", () => {
    assert.match(JS, /\^\\d\{8\}\$/);
    assert.match(JS, /numero\.textContent = codigo/);
});

test("expiração exibida vem do servidor", () => {
    assert.match(JS, /validade_minutos/);
    assert.match(JS, /expira_em/);
});

test("revogação exige confirmação e usa DELETE", () => {
    assert.match(JS, /window\.confirm\(/);
    assert.match(JS, /"DELETE"/);
    assert.match(JS, /encodeURIComponent\(dispositivo\.id\)/);
});

test("navegação mantém o painel acessível", () => {
    for (const pagina of ["index.html", "produtos.html", "produto.html"]) {
        const html = pub(pagina);
        assert.match(html, /href="pareamento\.html"/, pagina);
    }
});

test("upload e sincronização TratoCap permanecem fora do escopo do painel", () => {
    assert.doesNotMatch(JS, /\/api\/tratocap\/upload/);
    const tratocap = fs.readFileSync(path.join(RAIZ, "api", "routes", "tratocap.js"), "utf8");
    assert.match(tratocap, /router\.post\("\/upload", limitarUpload/);
});
