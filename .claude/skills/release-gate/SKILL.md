---
name: release-gate
description: Corre o portão de release do Leagle Job (CLAUDE.md, secção Verification) e resume o resultado. Usar antes de um commit de baseline ou release.
disable-model-invocation: true
---

Corre, por esta ordem, e pára no primeiro que falhar:

1. `npm run test:unit`
2. `npm test`
3. `npm run jobfinder:health`
4. `npm run verify`

Para cada um, diz: passou/falhou, nº de testes e a primeira falha com ficheiro:linha.
No fim, diz se Codex, conector Gmail e sessão de browser estavam disponíveis nesta corrida (regra do CLAUDE.md: testes locais não provam integrações externas).
Não corrigir nada nem fazer commit: só relatar.
