# Autenticação administrativa por sessão

## Fluxo de acesso

O painel interno usa uma sessão de servidor em cookie HttpOnly chamado trato_session. O cookie é emitido no login com SameSite=Lax; o navegador o envia automaticamente nas requisições same-origin. A senha e o token da sessão não são armazenados no JavaScript nem em localStorage ou sessionStorage.

As telas internas (index.html, produtos.html, produto.html e anuncio.html) validam a sessão em GET /api/auth/me. Uma sessão ausente, expirada ou sem papel admin redireciona para /login.html.

As operações de cadastro, edição, exclusão, upload e seleção de imagens usam a sessão. O middleware de escrita verifica o cookie no servidor. O mecanismo Bearer legado continua disponível no backend para integrações existentes, mas não é solicitado pelas telas do painel.

## Primeiro administrador

Configure no ambiente protegido do Render:

- TRATO_ADMIN_EMAIL: e-mail da conta administrativa.
- TRATO_ADMIN_PASSWORD: senha com pelo menos 12 caracteres.

No boot, authService.bootstrapAdmin() cria o primeiro administrador somente se a tabela app_users ainda não contiver usuários. A senha é persistida como hash scrypt; o valor em texto puro não é gravado no banco.

Se já houver qualquer usuário na tabela e for necessário criar o administrador inicial, use o procedimento de bootstrap controlado:

1. Configure temporariamente TRATO_AUTH_SETUP_TOKEN no ambiente do servidor com um segredo aleatório forte.
2. Envie POST /api/auth/bootstrap com JSON contendo email e password, e o cabeçalho x-trato-setup-token.
3. Confirme a resposta HTTP 201 e entre pela tela /login.html.
4. Remova TRATO_AUTH_SETUP_TOKEN do Render após o uso.

Não coloque senhas, tokens ou valores reais em commits, documentação versionada, mensagens de log ou código do navegador.

## Verificações

Execute npm test para a suíte configurada. Antes de publicar uma alteração, valide também o login real, as operações de escrita e o upload no ambiente de homologação. O deploy em produção exige uma etapa separada de autorização.
