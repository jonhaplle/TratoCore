// Regressão: navegação entre telas depende da sessão HttpOnly, não de chave local.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const pub = n => fs.readFileSync(path.join(ROOT, "public", n), "utf8");

test("index, produtos e galeria não exigem campo de chave", () => {
    for (const page of ["index.html", "produtos.html", "produto.html"]) {
        assert.doesNotMatch(pub(page), /id="adminKey"/, page);
    }
});

test("telas internas carregam a validação central de sessão", () => {
    for (const page of ["index.html", "produtos.html", "produto.html", "anuncio.html"]) {
        assert.match(pub(page), /sessao\.js/, page);
    }
    assert.match(pub("sessao.js"), /fetch\("\/api\/auth\/me"/);
});

test("helpers de escrita não exigem chave digitada", () => {
    assert.match(pub("app.js"), /function cabecalhosComChave\(\)/);
    assert.match(pub("produtos.js"), /function cabecalhosEscrita\(\)/);
    assert.doesNotMatch(pub("app.js"), /Informe a chave administrativa/);
    assert.doesNotMatch(pub("produtos.js"), /Informe a chave administrativa/);
});

test("nenhuma tela transporta chave administrativa entre páginas", () => {
    for (const script of ["app.js", "produtos.js", "produto.js", "anuncio.js"]) {
        assert.doesNotMatch(pub(script), /__chaveAdmin|__chavePublicacao|adminKey/);
    }
});
