// Exige uma sessão online válida antes de abrir as telas internas do TratoCore.
// O cookie HttpOnly é enviado automaticamente pelo navegador; nenhuma chave
// administrativa ou senha fica armazenada no JavaScript.
(function () {
    "use strict";

    window.__sessaoAtiva = false;
    window.__sessaoPronta = false;

    fetch("/api/auth/me", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store"
    })
        .then(function (response) {
            if (!response.ok) return null;
            return response.json();
        })
        .then(function (data) {
            if (data && data.success && data.user && data.user.role === "admin") {
                window.__sessaoAtiva = true;
                window.__usuarioAtual = data.user;
                window.dispatchEvent(new Event("sessao-pronta"));
                return;
            }

            const destino = window.location.pathname + window.location.search;
            const next = destino.startsWith("/") && !destino.startsWith("//")
                ? "?next=" + encodeURIComponent(destino)
                : "";
            window.location.replace("/login.html" + next);
        })
        .catch(function () {
            const destino = window.location.pathname + window.location.search;
            const next = destino.startsWith("/") && !destino.startsWith("//")
                ? "?next=" + encodeURIComponent(destino)
                : "";
            window.location.replace("/login.html" + next);
        })
        .finally(function () {
            window.__sessaoPronta = true;
        });
})();
