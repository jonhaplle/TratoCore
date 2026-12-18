-- ============================================================================
-- RECONCILIAÇÃO DO ÁLBUM "Produto 01" → PRODUTO 210
-- VERSÃO 5 — arquivos separados, modo de bloqueio explícito, corrida coberta
--              (v5: o veredito P0 passou a conferir is_main)
-- ============================================================================
--
-- ESTE ARQUIVO É SOMENTE LEITURA. NENHUMA ALTERAÇÃO.
--
-- COMO USAR
--   1. Rode ESTE arquivo. Ele não abre transação, não trava nada e não altera
--      nada. Você pode rodar quantas vezes quiser, inclusive com o TratoCap
--      sincronizando normalmente.
--   2. Confira o bloco P0 (veredito). Se disser "PODE EXECUTAR", siga.
--   3. Só então, e somente com autorização, rode o arquivo de execução
--      RECONCILIACAO_PRODUTO_01_EXECUTAR.sql.
--
-- POR QUE SEPARADO
--   Na v3 a prévia e a execução estavam no MESMO arquivo. Um `\i` rodava as
--   duas coisas juntas — inclusive o BEGIN —, mesmo que você quisesse só ler.
--   Agora são arquivos distintos: este não tem BEGIN, LOCK nem UPDATE; o de
--   execução tem apenas a transação.
--
-- O QUE ESTE ARQUIVO FAZ
--   P0  veredito consolidado (uma linha, PODE EXECUTAR / NAO EXECUTAR)
--   P1  identidade de cada imagem, comparada com o esperado
--   P2  produtos 210 e 211 existem
--   P3  nenhum terceiro produto com imagem deste álbum
--   P4  jobs do álbum: estado atual e quais serão alinhados
--   P5  imagens atuais de 210, 211 e das duas do isqueiros (338, 339)
--   P6  plano declarado do que a execução vai fazer
--
-- ============================================================================


\echo ''
\echo '======================================================================'
\echo ' PREVIA — SOMENTE LEITURA. Nada sera alterado por este arquivo.'
\echo '======================================================================'


-- ----------------------------------------------------------------------------
-- P0 — VEREDITO CONSOLIDADO
-- ----------------------------------------------------------------------------
-- Uma linha com tudo o que precisa estar certo para a execução ser segura.
-- Se "veredito" != 'PODE EXECUTAR', pare e investigue.

\echo ''
\echo '--- P0 veredito consolidado ---'

WITH
imagens_esperadas(id, produto_esperado, uuid_esperado, sha_esperado, principal_esperada) AS (
    VALUES
        (336, 210,
         'foto_20261123_190343_649.jpg',
         '5bc91653e18d03b7a2f68e5de1ff852e1c3b3fc4721ebfdbbe84f6e0a34d9e3e',
         true),
        (337, 211,
         '5a8823ab-c14d-4fbf-8a14-691e951222f8',
         '09c228c4bc1af9f63389150f8c548c7b0901416e567613b4c15cec50d06583ee',
         true)
),
conferencia AS (
    SELECT
        e.id                                              AS imagem,
        pi.id IS NULL                                     AS ausente,
        pi.product_id IS DISTINCT FROM e.produto_esperado AS produto_errado,
        pi.client_uuid IS DISTINCT FROM e.uuid_esperado   AS uuid_divergente,
        pi.sha256      IS DISTINCT FROM e.sha_esperado    AS sha_divergente,
        -- A execução exige que a 336 seja a principal do 210 no final. Se já
        -- não for, ela aborta no E6 — então o veredito precisa reprovar aqui.
        pi.is_main     IS DISTINCT FROM e.principal_esperada AS is_main_divergente
    FROM imagens_esperadas e
    LEFT JOIN product_images pi ON pi.id = e.id
),
-- O produto 210 precisa terminar com exatamente 1 imagem principal (a 336).
-- A 337 entra como is_main = false; se já houvesse outra principal, o E6 aborta.
principais_210 AS (
    SELECT COUNT(*) AS qtd
    FROM product_images
    WHERE product_id = 210 AND is_main
)
SELECT
    (SELECT COUNT(*) FROM conferencia WHERE ausente)                                   AS imagens_ausentes,
    (SELECT COUNT(*) FROM conferencia WHERE produto_errado)                            AS em_produto_errado,
    (SELECT COUNT(*) FROM conferencia WHERE uuid_divergente)                           AS uuid_divergente,
    (SELECT COUNT(*) FROM conferencia WHERE sha_divergente)                            AS sha_divergente,
    (SELECT COUNT(*) FROM conferencia WHERE is_main_divergente)                        AS is_main_divergente,
    (SELECT qtd FROM principais_210)                                                   AS principais_no_210,
    (SELECT COUNT(*) FROM products WHERE id IN (210, 211))                             AS produtos_presentes,
    (
        SELECT COUNT(DISTINCT pi.product_id)
        FROM product_images pi
        JOIN tratocap_sync_jobs j ON j.client_uuid = pi.client_uuid
                                 AND j.album_name  = 'Produto 01'
        WHERE pi.product_id NOT IN (210, 211)
    )                                                                                   AS terceiros_produtos,
    (
        SELECT COUNT(*)
        FROM tratocap_sync_jobs
        WHERE album_name = 'Produto 01' AND destination = 'product'
          AND imported_product_id IS NOT NULL
          AND imported_product_id NOT IN (210, 211)
    )                                                                                   AS jobs_em_outro_produto,
    CASE
        WHEN (SELECT COUNT(*) FROM conferencia
               WHERE ausente OR produto_errado OR uuid_divergente OR sha_divergente) > 0
          THEN 'NAO EXECUTAR - identidade das imagens divergente'
        WHEN (SELECT COUNT(*) FROM conferencia WHERE is_main_divergente) > 0
          THEN 'NAO EXECUTAR - is_main divergente (a execucao exige 336 principal e 337 nao-principal)'
        WHEN (SELECT qtd FROM principais_210) <> 1
          THEN 'NAO EXECUTAR - o produto 210 deveria ter exatamente 1 imagem principal'
        WHEN (SELECT COUNT(*) FROM products WHERE id IN (210, 211)) <> 2
          THEN 'NAO EXECUTAR - produto 210 ou 211 ausente'
        WHEN (SELECT COUNT(DISTINCT pi.product_id)
                FROM product_images pi
                JOIN tratocap_sync_jobs j ON j.client_uuid = pi.client_uuid
                                         AND j.album_name  = 'Produto 01'
               WHERE pi.product_id NOT IN (210, 211)) > 0
          THEN 'NAO EXECUTAR - ha terceiro produto com imagem deste album'
        WHEN (SELECT COUNT(*) FROM tratocap_sync_jobs
               WHERE album_name = 'Produto 01' AND destination = 'product'
                 AND imported_product_id IS NOT NULL
                 AND imported_product_id NOT IN (210, 211)) > 0
          THEN 'NAO EXECUTAR - ha job ja importado para outro produto'
        ELSE 'PODE EXECUTAR'
    END                                                                                 AS veredito;


-- ----------------------------------------------------------------------------
-- P1 — IDENTIDADE DE CADA IMAGEM (linha a linha, para conferência visual)
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- P1 identidade das imagens 336 e 337 ---'

WITH imagens_esperadas(id, produto_esperado, uuid_esperado, sha_esperado) AS (
    VALUES
        (336, 210,
         'foto_20261123_190343_649.jpg',
         '5bc91653e18d03b7a2f68e5de1ff852e1c3b3fc4721ebfdbbe84f6e0a34d9e3e'),
        (337, 211,
         '5a8823ab-c14d-4fbf-8a14-691e951222f8',
         '09c228c4bc1af9f63389150f8c548c7b0901416e567613b4c15cec50d06583ee')
)
SELECT
    e.id                                       AS imagem,
    pi.product_id                              AS produto_atual,
    e.produto_esperado,
    pi.client_uuid                             AS uuid_no_banco,
    (pi.client_uuid IS NOT DISTINCT FROM e.uuid_esperado) AS uuid_ok,
    left(pi.sha256, 20) || '...'               AS sha_no_banco,
    (pi.sha256 IS NOT DISTINCT FROM e.sha_esperado)       AS sha_ok,
    pi.is_main
FROM imagens_esperadas e
LEFT JOIN product_images pi ON pi.id = e.id
ORDER BY e.id;


-- ----------------------------------------------------------------------------
-- P2 — PRODUTOS
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- P2 produtos 210 e 211 (esperado: 2 linhas) ---'

SELECT id, title, created_at
FROM products
WHERE id IN (210, 211)
ORDER BY id;


-- ----------------------------------------------------------------------------
-- P3 — TERCEIROS PRODUTOS COM IMAGEM DO ÁLBUM
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- P3 terceiros produtos com imagem do album (esperado: 0 linhas) ---'

SELECT pi.product_id, COUNT(*) AS imagens
FROM product_images pi
JOIN tratocap_sync_jobs j ON j.client_uuid = pi.client_uuid
                         AND j.album_name  = 'Produto 01'
WHERE pi.product_id NOT IN (210, 211)
GROUP BY pi.product_id
ORDER BY pi.product_id;


-- ----------------------------------------------------------------------------
-- P4 — JOBS DO ÁLBUM
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- P4.1 jobs por imported_product_id e status ---'

SELECT
    COALESCE(imported_product_id::TEXT, '(NULL - novo, nao importado)') AS produto,
    status,
    COUNT(*)                                                             AS jobs
FROM tratocap_sync_jobs
WHERE album_name = 'Produto 01'
  AND destination = 'product'
GROUP BY imported_product_id, status
ORDER BY imported_product_id NULLS FIRST, status;

\echo ''
\echo '--- P4.2 jobs que a execucao vai alinhar ao 210 (anote a contagem) ---'

SELECT id, client_uuid, imported_product_id, status, updated_at
FROM tratocap_sync_jobs
WHERE album_name = 'Produto 01'
  AND destination = 'product'
  AND imported_product_id IS DISTINCT FROM 210
ORDER BY id;

\echo '--- P4.3 contagem que a execucao precisa reproduzir ---'

SELECT COUNT(*) AS jobs_a_alinhar
FROM tratocap_sync_jobs
WHERE album_name = 'Produto 01'
  AND destination = 'product'
  AND imported_product_id IS DISTINCT FROM 210;


-- ----------------------------------------------------------------------------
-- P5 — IMAGENS ATUAIS
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- P5.1 imagens dos produtos 210, 211 e 212 ---'

SELECT product_id,
       COUNT(*)                            AS imagens,
       array_agg(id ORDER BY id)           AS ids,
       array_agg(is_main ORDER BY id)      AS is_main
FROM product_images
WHERE product_id IN (210, 211, 212)
GROUP BY product_id
ORDER BY product_id;

\echo ''
\echo '--- P5.2 imagens 338 e 339 (isqueiros) - NAO devem mudar ---'
\echo '--- anote product_id, sha e is_main: a execucao vai comparar ---'

SELECT id, product_id, client_uuid, sha256, is_main
FROM product_images
WHERE id IN (338, 339)
ORDER BY id;


-- ----------------------------------------------------------------------------
-- P6 — PLANO DECLARADO (o que a execução vai fazer, exatamente)
-- ----------------------------------------------------------------------------

\echo ''
\echo '--- P6 plano declarado ---'

SELECT * FROM (VALUES
    ('1', 'UPDATE product_images SET product_id=210, is_main=false WHERE id=337 AND product_id=211',
          '1 linha: a imagem 337 muda de produto. is_main vira false pois 336 ja e a principal. Contagem comparada com o valor FIXO 1.'),
    ('2', 'UPDATE tratocap_sync_jobs SET imported_product_id=210 WHERE album_name=''Produto 01'' AND destination=''product'' AND imported_product_id IS DISTINCT FROM 210',
          'alinhar os jobs ao 210, com RETURNING. A contagem e comparada com o que a PROPRIA transacao selecionou; para comparar com o numero do P4.3, defina SET tratocore.jobs_esperados antes de rodar.'),
    ('3', 'COMMIT ou ROLLBACK',
          'decisao imediata do operador; a transacao fica aberta apenas alguns segundos'),
    ('NAO', 'DELETE FROM products / product_images',
          'nao ocorre em nenhuma hipotese'),
    ('NAO', 'UPDATE em products',
          'nao ocorre: os cadastros 210 e 211 nao sao alterados'),
    ('NAO', 'qualquer operacao no produto 212 ou nas imagens 338/339',
          'nao ocorre: o isqueiros nao e tocado')
) AS plano(passo, comando, efeito);

\echo ''
\echo '--- P6.1 contagem de jobs a informar na execucao ---'
\echo '--- anote o valor de jobs_a_alinhar do P4.3 e use em: SET tratocore.jobs_esperados = ''N''; ---'


\echo ''
\echo '======================================================================'
\echo ' FIM DA PREVIA'
\echo ''
\echo ' Se o P0 disse "PODE EXECUTAR", e somente com autorizacao explicita,'
\echo ' rode o arquivo: RECONCILIACAO_PRODUTO_01_EXECUTAR.sql'
\echo ' Nada foi alterado por este arquivo.'
\echo '======================================================================'
