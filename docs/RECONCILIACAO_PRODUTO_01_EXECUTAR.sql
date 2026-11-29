-- ============================================================================
-- RECONCILIAÇÃO DO ÁLBUM "Produto 01" → PRODUTO 210
-- EXECUÇÃO — cada arquivo tem um modo de bloqueio EXPLÍCITO
-- ============================================================================
--
-- NÃO RODE ESTE ARQUIVO SEM AUTORIZAÇÃO EXPLÍCITA.
-- Ele altera dados. Rode primeiro RECONCILIACAO_PRODUTO_01_PREVIA.sql.
--
-- ────────────────────────────────────────────────────────────────────────────
-- O QUE MUDOU DA v3 PARA A v5
-- ────────────────────────────────────────────────────────────────────────────
-- (1) ARQUIVO SEPARADO. A prévia está em RECONCILIACAO_PRODUTO_01_PREVIA.sql.
--     Este arquivo tem só a transação. Rodar a prévia não abre transação nem
--     trava nada; rodar este não mostra previa nenhuma.
--
-- (2) A CORRIDA DE JOB NOVO FOI FECHADA — não apenas mitigada.
--     Na v3, a trava por linha não impedia que a sincronização INSERISSE um
--     job novo: o INSERT usa ON CONFLICT (client_uuid), chave diferente de
--     album_name. Um job novo podia ser inserido (ou importado) entre a
--     pós-checagem e o COMMIT.
--     Aqui usamos SHARE ROW EXCLUSIVE em tratocap_sync_jobs, que conflita com
--     o ROW EXCLUSIVE de qualquer INSERT/UPDATE/DELETE nessa tabela. Enquanto
--     a transação estiver aberta, a sincronização NÃO consegue inserir nem
--     importar job algum — a corrida deixa de existir, em vez de ser apenas
--     improvável.
--
--     POR QUE ISSO É ACEITÁVEL AGORA (na v2 não era):
--       - a prévia já foi lida e revisada ANTES de começar;
--       - a transação tem 5 comandos e dura segundos;
--       - lock_timeout de 5s aborta em vez de ficar na fila;
--       - idle_in_transaction_session_timeout de 15s aborta se o operador
--         demorar a decidir, liberando a trava sozinho.
--     A janela de bloqueio é a duração da decisão, limitada a 15s (idle_in_transaction_session_timeout).
--
--     Nas imagens, continua FOR UPDATE por linha: só 336 e 337 são travadas,
--     e product_images não recebe escrita da sincronização durante o import
--     deste álbum (a linha é criada antes, no enfileiramento).
--
-- (3) CONTAGEM DE LINHAS VERIFICADA — E O QUE ISSO NÃO PROVA.
--
--     product_images: a contagem é comparada com um valor FIXO (1). É uma
--     verificação absoluta: se a 337 não estiver no 211, aborta.
--
--     tratocap_sync_jobs: a contagem é comparada com a quantidade de linhas
--     que a PRÓPRIA transação selecionou (_jobs_alvo). Isso prova que o
--     UPDATE atingiu exatamente o que queria atingir, mas NÃO compara com o
--     número que a prévia mostrou no P4.3 — a transação não tem como saber o
--     valor que você leu na prévia.
--
--     Ou seja: se um job novo chegar entre a prévia e a execução, a execução
--     seleciona e alinha esse job também, e o total sobe em relação ao P4.3
--     sem que nada aborte. A trava SHARE ROW EXCLUSIVE impede que isso
--     aconteça DURANTE a transação, não no intervalo entre a prévia e o E2.
--
--     Para fechar essa lacuna, defina o número lido no P4.3 na variável
--     abaixo. Se ficar NULL, a comparação é pulada e um aviso é emitido.
--     Se divergir, RAISE EXCEPTION e a transação é desfeita.
--
-- (4) 338/339 COMPARADAS EM sha256, client_uuid, product_id E is_main.
--     E a 336 agora tem EXIGENCIA POSITIVA: precisa ser is_main = true, e o
--     210 precisa terminar com exatamente 1 imagem principal. A v4 apenas
--     conferia que is_main nao tinha mudado — se ja fosse false, passava.
--
-- (5) A CONTAGEM DE JOBS pode ser comparada com a previa. A v4 comparava o
--     UPDATE apenas com a selecao da propria transacao, nunca com o numero
--     que o P4.3 mostrou. Agora, se o operador definir
--         SET tratocore.jobs_esperados = 'N';
--     a execucao aborta quando o total diverge. Sem definir, emite WARNING.
--     A v3 comparava só sha256 e product_id.
--
-- ============================================================================


\echo ''
\echo '======================================================================'
\echo ' EXECUCAO — ALTERA DADOS. A transacao fica ABERTA no final.'
\echo '======================================================================'

BEGIN;

-- ----------------------------------------------------------------------------
-- E1 — Timeouts e bloqueio
-- ----------------------------------------------------------------------------
-- lock_timeout:                  se a trava não vier em 5s, aborta.
-- statement_timeout:             nenhum comando isolado passa de 15s.
-- idle_in_transaction_session_timeout: se a decisão demorar mais de 15s, o
--   PostgreSQL ABORTA a transação e libera todas as travas sozinho.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';
SET LOCAL idle_in_transaction_session_timeout = '15s';

-- ----------------------------------------------------------------------------
-- E2 — Travas
-- ----------------------------------------------------------------------------

\echo '--- E2.1 travando as imagens 336 e 337 (por linha) ---'

SELECT id FROM product_images
WHERE id IN (336, 337)
ORDER BY id
FOR UPDATE;

\echo '--- E2.2 travando tratocap_sync_jobs contra QUALQUER escrita ---'
\echo '---     (fecha a corrida de job novo; a sincronizacao espera ou aborta) ---'

LOCK TABLE tratocap_sync_jobs IN SHARE ROW EXCLUSIVE MODE;

-- ----------------------------------------------------------------------------
-- E3 — Pré-condições (repetidas: o estado pode ter mudado desde a prévia)
-- ----------------------------------------------------------------------------

\echo '--- E3 conferindo identidades e estado ---'

DO $$
DECLARE
    c_uuid_336 CONSTANT TEXT := 'foto_20261123_190343_649.jpg';
    c_sha_336  CONSTANT TEXT := '5bc91653e18d03b7a2f68e5de1ff852e1c3b3fc4721ebfdbbe84f6e0a34d9e3e';
    c_uuid_337 CONSTANT TEXT := '5a8823ab-c14d-4fbf-8a14-691e951222f8';
    c_sha_337  CONSTANT TEXT := '09c228c4bc1af9f63389150f8c548c7b0901416e567613b4c15cec50d06583ee';

    v RECORD;
BEGIN
    SELECT id, product_id, client_uuid, sha256, is_main INTO v FROM product_images WHERE id = 336;
    IF NOT FOUND THEN RAISE EXCEPTION 'E3: imagem 336 nao existe'; END IF;
    IF v.product_id <> 210 THEN RAISE EXCEPTION 'E3: imagem 336 esta no produto %', v.product_id; END IF;
    IF v.client_uuid IS DISTINCT FROM c_uuid_336 THEN RAISE EXCEPTION 'E3: uuid da 336 divergente'; END IF;
    IF v.sha256 IS DISTINCT FROM c_sha_336 THEN RAISE EXCEPTION 'E3: sha256 da 336 divergente'; END IF;

    -- is_main conferido ANTES de qualquer alteracao. Sem isto, o E6 abortaria
    -- so depois dos UPDATEs — a transacao teria feito trabalho e só então
    -- recusado o commit. Aqui ela nem chega a alterar.
    IF v.is_main IS NOT TRUE THEN
        RAISE EXCEPTION 'E3: a imagem 336 ja nao e a principal do produto 210 (is_main = %)', v.is_main;
    END IF;

    SELECT id, product_id, client_uuid, sha256, is_main INTO v FROM product_images WHERE id = 337;
    IF NOT FOUND THEN RAISE EXCEPTION 'E3: imagem 337 nao existe'; END IF;
    IF v.product_id <> 211 THEN RAISE EXCEPTION 'E3: imagem 337 esta no produto %', v.product_id; END IF;
    IF v.client_uuid IS DISTINCT FROM c_uuid_337 THEN RAISE EXCEPTION 'E3: uuid da 337 divergente'; END IF;
    IF v.sha256 IS DISTINCT FROM c_sha_337 THEN RAISE EXCEPTION 'E3: sha256 da 337 divergente'; END IF;

    IF v.is_main IS NOT TRUE THEN
        RAISE EXCEPTION 'E3: a imagem 337 deveria ser a principal do produto 211 antes da operacao (is_main = %)', v.is_main;
    END IF;

    -- O 210 precisa ter exatamente 1 principal HOJE (a 336). A 337 entra como
    -- false; se ja houvesse outra principal, o E6 reprovaria — melhor reprovar
    -- aqui, antes de escrever.
    IF (SELECT COUNT(*) FROM product_images WHERE product_id = 210 AND is_main) <> 1 THEN
        RAISE EXCEPTION 'E3: o produto 210 deveria ter exatamente 1 imagem principal, tem %',
            (SELECT COUNT(*) FROM product_images WHERE product_id = 210 AND is_main);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM products WHERE id = 210) THEN RAISE EXCEPTION 'E3: produto 210 ausente'; END IF;
    IF NOT EXISTS (SELECT 1 FROM products WHERE id = 211) THEN RAISE EXCEPTION 'E3: produto 211 ausente'; END IF;

    IF (SELECT COUNT(DISTINCT pi.product_id)
          FROM product_images pi
          JOIN tratocap_sync_jobs j ON j.client_uuid = pi.client_uuid
                                   AND j.album_name  = 'Produto 01'
         WHERE pi.product_id NOT IN (210, 211)) > 0 THEN
        RAISE EXCEPTION 'E3: existe terceiro produto com imagem deste album';
    END IF;

    IF (SELECT COUNT(*) FROM tratocap_sync_jobs
         WHERE album_name = 'Produto 01' AND destination = 'product'
           AND imported_product_id IS NOT NULL
           AND imported_product_id NOT IN (210, 211)) > 0 THEN
        RAISE EXCEPTION 'E3: existe job ja importado para outro produto';
    END IF;

    RAISE NOTICE 'E3 OK: identidades conferidas, produtos presentes, nenhum terceiro, nenhum job em outro produto.';
END $$;

-- ----------------------------------------------------------------------------
-- E4 — Fotografar o estado (4 imagens, 4 colunas cada)
-- ----------------------------------------------------------------------------

CREATE TEMP TABLE _antes ON COMMIT DROP AS
SELECT id, product_id, client_uuid, sha256, is_main
FROM product_images
WHERE id IN (336, 337, 338, 339);

\echo '--- E4 fotografia do estado anterior ---'
SELECT id, product_id, left(sha256, 20) || '...' AS sha, client_uuid, is_main
FROM _antes ORDER BY id;

-- ----------------------------------------------------------------------------
-- E5 — ALTERAÇÕES, com contagem de linhas conferida
-- ----------------------------------------------------------------------------

\echo '--- E5.1 transferindo a imagem 337 do 211 para o 210 (esperado: 1 linha) ---'

DO $$
DECLARE
    v_afetadas INTEGER;
BEGIN
    UPDATE product_images
       SET product_id = 210,
           is_main    = false
     WHERE id = 337
       AND product_id = 211;

    GET DIAGNOSTICS v_afetadas = ROW_COUNT;

    IF v_afetadas <> 1 THEN
        RAISE EXCEPTION 'E5.1: esperado 1 linha em product_images, afetadas %', v_afetadas;
    END IF;

    RAISE NOTICE 'E5.1 OK: % linha afetada.', v_afetadas;
END $$;

\echo '--- E5.2 alinhando os jobs do album ao 210 (contagem conferida) ---'

-- ┌──────────────────────────────────────────────────────────────────────────┐
-- │ AJUSTE OPCIONAL: número de jobs que a PREVIA mostrou no P4.3.            │
-- │                                                                          │
-- │ Se preenchido, a execução aborta quando o total divergir do que você     │
-- │ leu na prévia — cobrindo o intervalo entre a prévia e a execução.        │
-- │ Se deixado NULL, a comparação é pulada e um AVISO é emitido.             │
-- │                                                                          │
-- │ Exemplo:  SET tratocore.jobs_esperados = '2';                            │
-- └──────────────────────────────────────────────────────────────────────────┘

-- SET tratocore.jobs_esperados = 'N';

CREATE TEMP TABLE _jobs_alvo ON COMMIT DROP AS
SELECT id FROM tratocap_sync_jobs
WHERE album_name = 'Produto 01'
  AND destination = 'product'
  AND imported_product_id IS DISTINCT FROM 210;

\echo '---      jobs selecionados AGORA para alinhar ---'
SELECT COUNT(*) AS jobs_alvo_agora FROM _jobs_alvo;
\echo '---      (confira com o P4.3 da previa. Se divergir, o SET acima aborta.) ---'

DO $$
DECLARE
    v_esperadas  INTEGER;
    v_afetadas   INTEGER;
    v_ids        BIGINT[];
    v_returned   BIGINT[];
    v_da_previa  TEXT;
    v_esperado_n INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_esperadas FROM _jobs_alvo;

    -- --- Comparação opcional com o número lido na prévia (P4.3) -------------
    v_da_previa := current_setting('tratocore.jobs_esperados', true);

    IF v_da_previa IS NULL OR btrim(v_da_previa) = '' THEN
        RAISE WARNING
            'E5.2: `SET tratocore.jobs_esperados` nao foi definido. A contagem NAO sera comparada com o P4.3 da previa; sera verificado apenas o alinhamento entre o que esta transacao selecionou e o que ela afetou. Para comparar, defina o valor antes de rodar.'
            ;
    ELSE
        BEGIN
            v_esperado_n := v_da_previa::INTEGER;
        EXCEPTION WHEN others THEN
            RAISE EXCEPTION 'E5.2: tratocore.jobs_esperados nao e um numero inteiro valido: %', v_da_previa;
        END;

        IF v_esperadas <> v_esperado_n THEN
            RAISE EXCEPTION
                'E5.2: a previa mostrou % job(s) a alinhar (P4.3), mas agora ha %. Algum job chegou ou mudou entre a previa e a execucao. Abortando.',
                v_esperado_n, v_esperadas;
        END IF;

        RAISE NOTICE 'E5.2: contagem confere com a previa (% job(s)).', v_esperado_n;
    END IF;

    -- --- Alinhamento entre seleção e UPDATE (sempre) ------------------------
    WITH alvo AS (
        UPDATE tratocap_sync_jobs
           SET imported_product_id = 210,
               updated_at          = NOW()
         WHERE id IN (SELECT id FROM _jobs_alvo)
           AND imported_product_id IS DISTINCT FROM 210
        RETURNING id
    )
    SELECT COUNT(*), array_agg(id ORDER BY id) INTO v_afetadas, v_returned FROM alvo;

    SELECT array_agg(id ORDER BY id) INTO v_ids FROM _jobs_alvo;

    -- As linhas retornadas precisam ser EXATAMENTE as selecionadas.
    IF v_returned::BIGINT[] IS DISTINCT FROM v_ids THEN
        RAISE EXCEPTION 'E5.2: linhas retornadas % diferem das alvo %',
            coalesce(v_returned::TEXT, '[]'), coalesce(v_ids::TEXT, '[]');
    END IF;

    IF v_afetadas <> v_esperadas THEN
        RAISE EXCEPTION 'E5.2: esperado % linha(s), afetadas %', v_esperadas, v_afetadas;
    END IF;

    RAISE NOTICE 'E5.2 OK: % job(s) alinhado(s) ao produto 210, ids: %', v_afetadas, v_returned;
END $$;

-- ----------------------------------------------------------------------------
-- E6 - Pos-condicoes com comparacao REAL (336/337/338/339)
-- ----------------------------------------------------------------------------

\echo '--- E6 verificando resultado ---'

DO $$
DECLARE
    a336 RECORD; a337 RECORD; a338 RECORD; a339 RECORD;
    d336 RECORD; d337 RECORD; d338 RECORD; d339 RECORD;
    v_qtd_210  INTEGER;
    v_qtd_211  INTEGER;
    v_outros   INTEGER;
    v_nulos    INTEGER;
BEGIN
    SELECT * INTO a336 FROM _antes WHERE id = 336;
    SELECT * INTO a337 FROM _antes WHERE id = 337;
    SELECT * INTO a338 FROM _antes WHERE id = 338;
    SELECT * INTO a339 FROM _antes WHERE id = 339;

    SELECT id, product_id, client_uuid, sha256, is_main INTO d336 FROM product_images WHERE id = 336;
    SELECT id, product_id, client_uuid, sha256, is_main INTO d337 FROM product_images WHERE id = 337;
    SELECT id, product_id, client_uuid, sha256, is_main INTO d338 FROM product_images WHERE id = 338;
    SELECT id, product_id, client_uuid, sha256, is_main INTO d339 FROM product_images WHERE id = 339;

    -- 6.1 — 336: idêntica em TODAS as colunas E continua sendo a principal.
    --        "Não mudou" não basta: se a 336 já estivesse com is_main = false
    --        antes da operação, a comparação passaria silenciosamente. A
    --        operação depende de a 336 ser a imagem principal do 210 — é por
    --        isso que a 337 entra como is_main = false.
    IF d336 IS NULL THEN RAISE EXCEPTION 'E6: imagem 336 desapareceu'; END IF;
    IF d336.sha256      IS DISTINCT FROM a336.sha256      THEN RAISE EXCEPTION 'E6: sha256 da 336 mudou'; END IF;
    IF d336.client_uuid IS DISTINCT FROM a336.client_uuid THEN RAISE EXCEPTION 'E6: client_uuid da 336 mudou'; END IF;
    IF d336.is_main     IS DISTINCT FROM a336.is_main     THEN RAISE EXCEPTION 'E6: is_main da 336 mudou'; END IF;
    IF d336.product_id  IS DISTINCT FROM 210              THEN RAISE EXCEPTION 'E6: imagem 336 saiu do 210'; END IF;

    -- Exigência positiva: a 336 PRECISA ser a principal no final.
    IF d336.is_main IS NOT TRUE THEN
        RAISE EXCEPTION 'E6: a imagem 336 deveria ser a principal do produto 210 (is_main = %)', d336.is_main;
    END IF;

    -- E precisa ser a ÚNICA principal do 210 (a 337 entrou como false).
    IF (SELECT COUNT(*) FROM product_images
         WHERE product_id = 210 AND is_main) <> 1 THEN
        RAISE EXCEPTION 'E6: o produto 210 deveria ter exatamente 1 imagem principal, tem %',
            (SELECT COUNT(*) FROM product_images WHERE product_id = 210 AND is_main);
    END IF;

    -- 6.2 — 337: mudou SÓ product_id (e is_main, de true para false).
    IF d337 IS NULL THEN RAISE EXCEPTION 'E6: imagem 337 desapareceu'; END IF;
    IF d337.sha256      IS DISTINCT FROM a337.sha256      THEN RAISE EXCEPTION 'E6: sha256 da 337 mudou'; END IF;
    IF d337.client_uuid IS DISTINCT FROM a337.client_uuid THEN RAISE EXCEPTION 'E6: client_uuid da 337 mudou'; END IF;
    IF d337.product_id  IS DISTINCT FROM 210              THEN RAISE EXCEPTION 'E6: imagem 337 nao chegou ao 210'; END IF;
    IF d337.is_main     IS DISTINCT FROM false            THEN RAISE EXCEPTION 'E6: is_main da 337 deveria ser false'; END IF;

    -- 6.3 — 338 e 339 (isqueiros): IDÊNTICAS em product_id, client_uuid,
    --        sha256 E is_main. A v3 não conferia is_main.
    IF d338 IS NULL THEN RAISE EXCEPTION 'E6: imagem 338 desapareceu'; END IF;
    IF d338.product_id  IS DISTINCT FROM a338.product_id  THEN RAISE EXCEPTION 'E6: product_id da 338 mudou'; END IF;
    IF d338.client_uuid IS DISTINCT FROM a338.client_uuid THEN RAISE EXCEPTION 'E6: client_uuid da 338 mudou'; END IF;
    IF d338.sha256      IS DISTINCT FROM a338.sha256      THEN RAISE EXCEPTION 'E6: sha256 da 338 mudou'; END IF;
    IF d338.is_main     IS DISTINCT FROM a338.is_main     THEN RAISE EXCEPTION 'E6: is_main da 338 mudou'; END IF;

    IF d339 IS NULL THEN RAISE EXCEPTION 'E6: imagem 339 desapareceu'; END IF;
    IF d339.product_id  IS DISTINCT FROM a339.product_id  THEN RAISE EXCEPTION 'E6: product_id da 339 mudou'; END IF;
    IF d339.client_uuid IS DISTINCT FROM a339.client_uuid THEN RAISE EXCEPTION 'E6: client_uuid da 339 mudou'; END IF;
    IF d339.sha256      IS DISTINCT FROM a339.sha256      THEN RAISE EXCEPTION 'E6: sha256 da 339 mudou'; END IF;
    IF d339.is_main     IS DISTINCT FROM a339.is_main     THEN RAISE EXCEPTION 'E6: is_main da 339 mudou'; END IF;

    -- 6.4 — contagens
    SELECT COUNT(*) INTO v_qtd_210 FROM product_images WHERE product_id = 210;
    IF v_qtd_210 <> 2 THEN RAISE EXCEPTION 'E6: produto 210 com % imagens', v_qtd_210; END IF;

    SELECT COUNT(*) INTO v_qtd_211 FROM product_images WHERE product_id = 211;
    IF v_qtd_211 <> 0 THEN RAISE EXCEPTION 'E6: produto 211 ainda com % imagens', v_qtd_211; END IF;

    IF NOT EXISTS (SELECT 1 FROM products WHERE id = 211) THEN
        RAISE EXCEPTION 'E6: produto 211 desapareceu';
    END IF;

    -- 6.5 — nenhum job do álbum em outro produto
    SELECT COUNT(*) INTO v_outros
    FROM tratocap_sync_jobs
    WHERE album_name = 'Produto 01' AND destination = 'product'
      AND imported_product_id IS NOT NULL
      AND imported_product_id <> 210;

    IF v_outros <> 0 THEN
        RAISE EXCEPTION 'E6: % job(s) do album fora do produto 210', v_outros;
    END IF;

    -- 6.6 — jobs novos: com a tabela travada por SHARE ROW EXCLUSIVE desde o
    --        E2.2, NÃO pode ter entrado job novo durante a transação.
    SELECT COUNT(*) INTO v_nulos
    FROM tratocap_sync_jobs
    WHERE album_name = 'Produto 01' AND destination = 'product'
      AND imported_product_id IS NULL;

    RAISE NOTICE 'E6 OK: 336/337 conferidas; 338/339 identicas em 4 colunas;';
    RAISE NOTICE '        210 com 336+337; 211 sem imagens porem existente;';
    RAISE NOTICE '        jobs nao nulos todos no 210; jobs nulos (nao importados) = %.', v_nulos;
END $$;

-- ----------------------------------------------------------------------------
-- E7 — Saídas para a decisão imediata
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- E7.1 comparativo antes x depois (4 colunas por imagem) ---'

SELECT
    a.id                                                 AS imagem,
    (a.product_id  IS NOT DISTINCT FROM d.product_id)    AS product_id_igual,
    (a.client_uuid IS NOT DISTINCT FROM d.client_uuid)   AS client_uuid_igual,
    (a.sha256      IS NOT DISTINCT FROM d.sha256)        AS sha256_igual,
    (a.is_main     IS NOT DISTINCT FROM d.is_main)       AS is_main_igual,
    a.product_id                                         AS produto_antes,
    d.product_id                                         AS produto_depois
FROM _antes a
LEFT JOIN product_images d ON d.id = a.id
ORDER BY a.id;

\echo '--- E7.2 imagens do 210 e 211 (esperado: 210 -> 336,337 ; 211 -> vazio) ---'

SELECT id, product_id, client_uuid, is_main, left(sha256, 20) || '...' AS sha
FROM product_images
WHERE product_id IN (210, 211)
ORDER BY product_id, id;

\echo '--- E7.3 os dois produtos continuam existindo ---'

SELECT id, title FROM products WHERE id IN (210, 211) ORDER BY id;

\echo '--- E7.4 jobs do album ---'

SELECT COALESCE(imported_product_id::TEXT, '(NULL - nao importado)') AS produto,
       status,
       COUNT(*) AS jobs
FROM tratocap_sync_jobs
WHERE album_name = 'Produto 01' AND destination = 'product'
GROUP BY imported_product_id, status
ORDER BY imported_product_id NULLS FIRST, status;

-- ============================================================================
-- E8 — DECISÃO IMEDIATA
-- ============================================================================
--
-- A transação está ABERTA.
--
-- Trava mantida: tratocap_sync_jobs inteira (SHARE ROW EXCLUSIVE) + imagens
-- 336 e 337. Durante este intervalo a sincronização NÃO consegue inserir,
-- atualizar nem importar jobs — é isso que fecha a corrida.
--
-- Por isso: decida AGORA.
--
--    COMMIT;      se o E7 estiver conforme
--    ROLLBACK;    se qualquer coisa divergir
--
-- Se você demorar mais de 15s, idle_in_transaction_session_timeout ABORTA
-- a transação e libera as travas sozinho. Se a sessão fechar, o PostgreSQL
-- faz ROLLBACK.
--
-- ============================================================================
