const test = require("node:test");
const assert = require("node:assert/strict");

const auth = require("./auth.service");

test("senha é persistida como hash scrypt e verificada corretamente", () => {
    const password = "uma-senha-forte-123";
    const hash = auth.hashPassword(password);

    assert.match(hash, /^scrypt\$/);
    assert.equal(auth.verifyPassword(password, hash), true);
    assert.equal(auth.verifyPassword("senha-errada", hash), false);
    assert.notEqual(hash, password);
});

test("senha curta é rejeitada", () => {
    assert.throws(() => auth.hashPassword("curta"), /pelo menos 12/);
});

test("cookies de sessão são lidos sem expor o token", () => {
    const cookies = auth.parseCookies("a=1; trato_session=abc%2B123; outro=x");
    assert.equal(cookies.trato_session, "abc+123");
    assert.equal(auth.getSessionToken({ headers: { cookie: "trato_session=token-teste" } }), "token-teste");
    assert.equal(auth.getSessionToken({ headers: {} }), "");
});
