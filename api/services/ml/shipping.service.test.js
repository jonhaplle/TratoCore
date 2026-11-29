const test = require("node:test");
const assert = require("node:assert/strict");
const shipping = require("./shipping.service");

test("chooseShippingMode selects the preferred mode allowed by account and category", () => {
    assert.equal(
        shipping.chooseShippingMode(
            { modes: ["me1", "me2"] },
            { logistics: [{ mode: "me1" }, { mode: "me2" }] }
        ),
        "me2"
    );
});

test("chooseShippingMode returns null when account and category have no common mode", () => {
    assert.equal(
        shipping.chooseShippingMode(
            { modes: ["me1"] },
            { logistics: [{ mode: "me2" }] }
        ),
        null
    );
});

test("resolveShipping uses account and category preferences", async () => {
    const calls = [];
    const api = {
        async getMe() { return { id: 123 }; },
        async getShippingPreferences(id) { calls.push(["account", id]); return { modes: ["me1"] }; },
        async getCategoryShippingPreferences(id) { calls.push(["category", id]); return { logistics: [{ mode: "me1" }] }; }
    };
    assert.deepEqual(await shipping.resolveShipping(api, "MLB123"), {
        mode: "me1",
        local_pick_up: false,
        free_shipping: false
    });
    assert.deepEqual(calls, [["account", 123], ["category", "MLB123"]]);
});

test("resolveShipping fails closed when the API lookup is unavailable", async () => {
    const api = { async getMe() { throw new Error("offline"); } };
    assert.equal(await shipping.resolveShipping(api, "MLB123"), null);
});
