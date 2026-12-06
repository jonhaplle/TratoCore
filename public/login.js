(function () {
    "use strict";

    const form = document.getElementById("form-login");
    const email = document.getElementById("email");
    const password = document.getElementById("password");
    const button = document.getElementById("entrar");
    const erro = document.getElementById("erro");

    form.addEventListener("submit", async function (event) {
        event.preventDefault();
        erro.textContent = "";
        button.disabled = true;

        try {
            const response = await fetch("/api/auth/login", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    email: email.value.trim(),
                    password: password.value
                })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success) {
                erro.textContent = data.error || "Não foi possível entrar.";
                return;
            }
            const next = new URLSearchParams(window.location.search).get("next");
            window.location.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/index.html");
        } catch (_) {
            erro.textContent = "Não foi possível conectar ao servidor.";
        } finally {
            button.disabled = false;
            password.value = "";
        }
    });
})();
