/**
 * Painel de pareamento do TratoCap.
 * Usa exclusivamente a sessão HttpOnly do TratoCore.
 */
(function () {
    "use strict";

    // ------------------------------------------------------------------
    // Elementos
    // ------------------------------------------------------------------
    const campoApelido = document.getElementById("apelido");
    const btnGerar = document.getElementById("btnGerar");
    const resultadoCodigo = document.getElementById("resultadoCodigo");
    const mensagemGerar = document.getElementById("mensagemGerar");
    const btnListar = document.getElementById("btnListar");
    const mensagemLista = document.getElementById("mensagemLista");
    const tabela = document.getElementById("tabelaDispositivos");
    const corpoTabela = tabela ? tabela.querySelector("tbody") : null;
    const listaVazia = document.getElementById("listaVazia");

    // ------------------------------------------------------------------
    // Utilidades
    // ------------------------------------------------------------------

    /** Mostra uma mensagem padronizada. */
    function mostrar(alvo, tipo, texto) {
        if (!alvo) return;

        alvo.className = "mensagem " + tipo;
        alvo.textContent = texto;
        alvo.hidden = false;
    }

    function esconder(alvo) {
        if (!alvo) return;

        alvo.hidden = true;
        alvo.textContent = "";
    }

    /** Data legível, sem depender do formato do navegador. */
    function formatarData(valor) {
        if (!valor) return "—";

        const data = new Date(valor);

        if (Number.isNaN(data.getTime())) return String(valor);

        return data.toLocaleString("pt-BR", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit"
        });
    }

    /** Requisição autenticada pelo cookie HttpOnly da sessão. */
    async function chamarApi(metodo, caminho, corpo) {
        const opcoes = {
            method: metodo,
            credentials: "same-origin",
            cache: "no-store",
            headers: { "Content-Type": "application/json" }
        };

        if (corpo !== undefined) {
            opcoes.body = JSON.stringify(corpo);
        }

        const resposta = await fetch(caminho, opcoes);

        let dados = {};
        try {
            dados = await resposta.json();
        } catch (_) {
            // Resposta sem JSON: segue com objeto vazio.
        }

        if (!resposta.ok) {
            const erro = new Error(mensagemDoErro(resposta.status, dados));
            erro.status = resposta.status;
            throw erro;
        }

        return dados;
    }

    /** Traduz o status HTTP em mensagem útil (sem expor a chave). */
    function mensagemDoErro(status, dados) {
        if (status === 401) {
            return "Sua sessão expirou. Entre novamente no TratoCore.";
        }

        if (status === 404) {
            return dados && dados.error ? dados.error : "Aparelho não encontrado ou já revogado.";
        }

        if (status === 503) {
            return "A autenticação do TratoCore está indisponível. Tente novamente.";
        }

        if (status === 429) {
            return "Muitas tentativas. Aguarde um minuto e tente novamente.";
        }

        return (dados && (dados.error || dados.erro)) || ("Falha na operação (HTTP " + status + ").");
    }

    // ------------------------------------------------------------------
    // GERAR CÓDIGO
    // ------------------------------------------------------------------

    async function gerarCodigo() {
        esconder(mensagemGerar);
        resultadoCodigo.hidden = true;
        resultadoCodigo.innerHTML = "";

        btnGerar.disabled = true;
        btnGerar.textContent = "GERANDO…";

        try {
            const dados = await chamarApi(
                "POST",
                "/api/tratocap/devices/pairing-code",
                { apelido: campoApelido ? campoApelido.value.trim() : "" }
            );

            const codigo = String(dados.codigo || "");

            if (!/^\d{8}$/.test(codigo)) {
                throw new Error("O servidor devolveu um código inesperado.");
            }

            exibirCodigo(codigo, dados);
            mostrar(mensagemGerar, "sucesso", "Código gerado. Digite-o no TratoCap dentro de 10 minutos.");
        } catch (erro) {
            mostrar(mensagemGerar, "erro", erro.message);
        } finally {
            btnGerar.disabled = false;
            btnGerar.textContent = "GERAR CÓDIGO";
        }
    }

    /** Renderiza o código em destaque, com a validade. */
    function exibirCodigo(codigo, dados) {
        resultadoCodigo.innerHTML = "";

        const numero = document.createElement("div");
        numero.className = "codigo-valor";
        numero.textContent = codigo;

        const validade = document.createElement("p");
        validade.className = "codigo-validade";

        const minutos = Number(dados.validade_minutos) || 10;
        const expira = dados.expira_em ? formatarData(dados.expira_em) : "em " + minutos + " minutos";

        validade.textContent = "Válido por " + minutos + " minutos (até " + expira + ").";

        resultadoCodigo.appendChild(numero);
        resultadoCodigo.appendChild(validade);
        resultadoCodigo.hidden = false;
    }

    // ------------------------------------------------------------------
    // LISTAR APARELHOS
    // ------------------------------------------------------------------

    async function listarDispositivos() {
        esconder(mensagemLista);

        btnListar.disabled = true;
        btnListar.textContent = "CARREGANDO…";

        try {
            const dados = await chamarApi("GET", "/api/tratocap/devices");

            renderizarDispositivos(Array.isArray(dados.dispositivos) ? dados.dispositivos : []);

            mostrar(mensagemLista, "sucesso", "Lista atualizada.");
        } catch (erro) {
            mostrar(mensagemLista, "erro", erro.message);

            tabela.hidden = true;
            listaVazia.hidden = true;
        } finally {
            btnListar.disabled = false;
            btnListar.textContent = "ATUALIZAR LISTA";
        }
    }

    function renderizarDispositivos(lista) {
        corpoTabela.innerHTML = "";

        if (!lista.length) {
            tabela.hidden = true;
            listaVazia.hidden = false;
            return;
        }

        listaVazia.hidden = true;
        tabela.hidden = false;

        for (const dispositivo of lista) {
            corpoTabela.appendChild(linhaDispositivo(dispositivo));
        }
    }

    function linhaDispositivo(dispositivo) {
        const linha = document.createElement("tr");

        const id = document.createElement("td");
        id.textContent = dispositivo.id ?? "—";

        const apelido = document.createElement("td");
        apelido.textContent = dispositivo.apelido || "(sem nome)";

        const criado = document.createElement("td");
        criado.textContent = formatarData(dispositivo.criado_em);

        const ultimoUso = document.createElement("td");
        ultimoUso.textContent = formatarData(dispositivo.ultimo_uso);

        const situacao = document.createElement("td");
        const rotulo = document.createElement("span");
        const revogado = Boolean(dispositivo.revogado);

        rotulo.className = "rotulo-situacao " + (revogado ? "situacao-revogado" : "situacao-ativo");
        rotulo.textContent = revogado ? "Revogado" : "Ativo";
        situacao.appendChild(rotulo);

        const acao = document.createElement("td");
        const botao = document.createElement("button");

        botao.type = "button";
        botao.className = "botao-revogar";
        botao.textContent = revogado ? "—" : "Revogar";
        botao.disabled = revogado;

        if (!revogado) {
            botao.addEventListener("click", function () {
                revogarDispositivo(dispositivo, botao);
            });
        }

        acao.appendChild(botao);

        linha.appendChild(id);
        linha.appendChild(apelido);
        linha.appendChild(criado);
        linha.appendChild(ultimoUso);
        linha.appendChild(situacao);
        linha.appendChild(acao);

        return linha;
    }

    // ------------------------------------------------------------------
    // REVOGAR
    // ------------------------------------------------------------------

    async function revogarDispositivo(dispositivo, botao) {
        const nome = dispositivo.apelido || ("ID " + dispositivo.id);

        const confirmado = window.confirm(
            "Revogar o aparelho \"" + nome + "\"?\n\n" +
            "Ele deixará de acessar as rotas protegidas e precisará de um novo código para voltar."
        );

        if (!confirmado) return;

        esconder(mensagemLista);
        botao.disabled = true;
        botao.textContent = "Revogando…";

        try {
            await chamarApi("DELETE", "/api/tratocap/devices/" + encodeURIComponent(dispositivo.id));

            mostrar(mensagemLista, "sucesso", "Aparelho \"" + nome + "\" revogado.");

            await listarDispositivos();
        } catch (erro) {
            mostrar(mensagemLista, "erro", erro.message);

            botao.disabled = false;
            botao.textContent = "Revogar";
        }
    }

    // ------------------------------------------------------------------
    // Inicialização
    // ------------------------------------------------------------------

    btnGerar.addEventListener("click", gerarCodigo);
    btnListar.addEventListener("click", listarDispositivos);

    // Enter no apelido dispara a geração.
    [campoApelido].forEach(function (campo) {
        if (!campo) return;

        campo.addEventListener("keydown", function (evento) {
            if (evento.key === "Enter") {
                evento.preventDefault();
                gerarCodigo();
            }
        });
    });
})();
