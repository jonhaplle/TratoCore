// Detecta a sessão online sem expor cookie ou token ao JavaScript.
(function () {
    "use strict";

    window.__sessaoAtiva = false;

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
            if (!data || !data.success || !data.user) return;
            window.__sessaoAtiva = true;
            window.__usuarioAtual = data.user;
            window.dispatchEvent(new Event("sessao-pronta"));
        })
        .catch(function () {
            // Mantém o fallback por chave sem expor erro técnico.
        });
})();
