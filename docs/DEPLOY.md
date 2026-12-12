# Publicação (deploy)

O código-fonte usa ES Modules soltos (~120 arquivos em `js/`). Servidos um a um, eles disparam uma rajada de requisições que o servidor do site (WordPress) bloqueia com **503**, e basta um módulo falhar para o simulador inteiro não iniciar. Por isso a publicação usa um bundle.

## Gerar

```bash
npm install      # só na primeira vez (instala o esbuild)
npm run build
```

Saída em `dist/` (fora do git):

| Arquivo | Conteúdo |
|---|---|
| `index.html` | Cópia da raiz, apontando para o bundle |
| `js/app.js` | Todo o `js/` em um arquivo minificado |
| `js/app.js.map` | Source map (depuração no navegador; opcional no servidor) |
| `css/`, `assets/` | Cópias |

`index.html` referencia `app.js?v=<hash>` e `style.css?v=<hash>`: cada build muda o hash e força o navegador a baixar a versão nova.

## Publicar

Subir o **conteúdo** de `dist/` mantendo a estrutura de pastas. Não publicar a raiz do repositório.

## Desenvolvimento

Nada muda: abrir `index.html` da raiz no Live Server (de preferência em `http://127.0.0.1:5500`) e rodar `npm test`. Para testar o bundle localmente, abrir `dist/index.html` no Live Server.
