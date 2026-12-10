// Regressão do fluxo de autenticação por sessão no frontend.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const pub = n => fs.readFileSync(path.join(ROOT, "public", n), "utf8");
const api = n => fs.readFileSync(path.join(ROOT, "api", n), "utf8");

test("telas internas não exibem campo de chave administrativa", () => {
    for (const page of ["index.html", "produtos.html", "produto.html"]) {
        assert.ok(!pub(page).includes('id="adminKey"'), page);
    }
});

test("telas internas validam sessão antes de liberar o painel", () => {
    for (const page of ["index.html", "produtos.html", "produto.html", "anuncio.html"]) {
        assert.match(pub(page), /sessao\.js/, page);
    }
    assert.match(pub("sessao.js"), /\/api\/auth\/me/);
    assert.match(pub("sessao.js"), /credentials:\s*"same-origin"/);
    assert.match(pub("sessao.js"), /user\.role === "admin"/);
});

test("cadastro e edição usam cabeçalhos JSON sem chave Bearer", () => {
    for (const [name, fn] of [["app.js", "cabecalhosComChave"], ["produtos.js", "cabecalhosEscrita"]]) {
        assert.match(pub(name), new RegExp("function " + fn + "\\(\\)"));
        assert.doesNotMatch(pub(name), /Authorization\s*:\s*["']Bearer/);
    }
    assert.doesNotMatch(pub("produto.js"), /Authorization\s*:\s*["']Bearer/);
});

test("frontend não abre prompt para pedir chave administrativa", () => {
    for (const script of ["app.js", "produtos.js", "produto.js", "anuncio.js"]) {
        assert.doesNotMatch(pub(script), /window\.prompt\s*\(/, script);
        assert.doesNotMatch(pub(script), /__chavePublicacao/, script);
    }
});

test("upload exige autenticação antes de executar Multer", () => {
    const upload = api("routes/upload.js");
    assert.match(upload, /require\("\.\.\/middleware\/publishKeyAuth"\)/);
    assert.match(upload, /router\.post\("\/",\s*requireAdminKey,\s*upload\.array/);
});

test("cookie de sessão é emitido no login e verificado no middleware", () => {
    assert.match(api("routes/auth.js"), /HttpOnly/);
    assert.match(api("routes/auth.js"), /Set-Cookie/);
    assert.match(api("middleware/publishKeyAuth.js"), /authService\.verifySession\(sessionToken\)/);
});
