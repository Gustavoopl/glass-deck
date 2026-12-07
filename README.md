# Glass Deck

**Seu celular como Stream Deck do Mac, pelo Wi-Fi, sem instalar nada no celular.**

Um celular parado (no meu caso, um iPhone 8 Plus) vira um painel de atalhos para o Mac: cada botão de vidro na tela abre um app no computador. O celular só usa o navegador, e o servidor no Mac é um único arquivo Node.js, sem nenhuma dependência externa.

> © 2026 Gustavo Pinheiro de Lima. Todos os direitos reservados.
> O código está aberto **para visualização e download para uso pessoal**. Veja a [LICENÇA](LICENSE) antes de reutilizar.

![Painel do Glass Deck com nove botões de vidro](imagens/painel.png)

## O problema
Painéis físicos como o Stream Deck são caros, e os apps de "controle remoto" pedem instalação nos dois lados, conta ou assinatura. A ideia foi reaproveitar um celular parado como painel de atalhos, com três regras:
- **Zero instalação no celular**: só o navegador.
- **Zero dependências no Mac**: um arquivo Node.js, sem `npm install`.
- **Seguro na rede de casa**: ninguém de fora da rede, nem outro aparelho sem o PIN, pode mandar comandos.

## Recursos
- **Até 12 botões grandes** de vidro fosco, pensados para o celular deitado, com o logo verdadeiro de cada app.
- **Retorno ao tocar:** o botão afunda, uma onda sai do ponto do dedo e aparece uma borda verde com ✓ e o aviso "Safari aberto". Num erro, o botão treme em vermelho e diz o motivo.
- **Funciona como app:** em "Adicionar à Tela de Início" ganha ícone próprio e abre em tela cheia.
- **Editor no próprio celular:** troque o app, o nome, a cor e o ícone de cada botão (até por uma foto da galeria), e adicione ou remova botões. A grade se reorganiza sozinha.
- **Tela de PIN** com teclado numérico próprio.
- **Inicia sozinho com o Mac** e volta se cair.

## Telas
| Toque com confirmação | Editor no celular | Tela de PIN |
|---|---|---|
| ![Botão do Safari com borda verde e o aviso "Safari aberto"](imagens/toque.png) | ![Editor com nome, app, cor e ícone de cada botão](imagens/editor.png) | ![Tela de PIN com teclado numérico](imagens/pin.png) |

**Em uso, ao lado do Mac:**

![iPhone com o Glass Deck aberto, ao lado do MacBook](imagens/setup.jpg)

## Stack
| Camada | Tecnologia |
|---|---|
| Servidor | **Node.js** puro (`http`, `crypto`, `fs`, `child_process`, `zlib`), sem dependências |
| Interface | **HTML + CSS + JavaScript** puros, num único arquivo, sem framework e sem build |
| Abrir apps | `open -a` do macOS, chamado com `execFile` (sem shell) |
| Logos reais | **AppKit** (`NSWorkspace.iconForFile`) via **JXA** (`osascript -l JavaScript`) |
| Ícone do app | PNG gerado pixel a pixel em Node, com `zlib` e CRC32 escritos à mão |
| Celular | **Safari no iOS** como web app (manifest, tela cheia) |

## Segurança em camadas
1. **Só rede local:** conexões de IPs não privados (fora de 10.x, 172.16–31.x, 192.168.x, link-local) são derrubadas antes de qualquer resposta.
2. **Proteção contra DNS rebinding:** cabeçalhos `Host` que não sejam IP, `localhost` ou `*.local` são recusados.
3. **PIN de 6 dígitos:** gerado com `crypto.randomInt` e comparado em tempo constante (`timingSafeEqual`). 5 erros bloqueiam aquele IP por 5 minutos.
4. **Sessões por token:** token aleatório de 256 bits no cabeçalho `X-Token` (não em cookie, o que impede CSRF). O servidor guarda só o hash SHA-256.
5. **Só comandos pré-autorizados:** o celular envia o *id* de um botão, nunca um comando. O único comando possível é `open -a <app>`, sem shell.
6. **Editor restrito:** o caminho passa por `realpath` e só são aceitos apps `.app` de `/Applications`, `/System/Applications` e `~/Applications`.
7. **Cabeçalhos de segurança:** CSP, `X-Frame-Options: DENY`, `nosniff` e `no-referrer`.

## Visual "vidro tosco"
- Cada botão usa `backdrop-filter: blur() saturate()` sobre manchas de cor que se movem devagar no fundo.
- A textura granulada vem de filtros SVG `feTurbulence` embutidos como data-URI. Nenhuma imagem externa.
- Bordas com luz desigual e sombra interna, para parecer espessura de vidro.

## Pensado para um aparelho antigo
- O iPhone 8 Plus fica no iOS 16, então o código evita recursos novos demais (`color-mix`, `:has`) e usa `-webkit-backdrop-filter`.
- Layout feito para 736×414 deitado; em pé aparece um aviso animado de "gire o celular".
- `touch-action: manipulation` deixa o toque instantâneo.

## Como usar
Requer macOS e Node.js 18 ou mais recente.

```bash
node server.js              # inicia na porta 8787
node server.js --new-pin    # troca o PIN e desconecta todos os celulares
PORT=9000 node server.js    # outra porta
```

### Ligar sozinho com o Mac
```bash
./autostart.sh            # instala: inicia no login e volta se cair
./autostart.sh remover    # desliga
```
O macOS não deixa serviços em segundo plano rodarem de Documentos, então o script instala uma cópia em `~/Library/Application Support/Glass Deck`. Depois de mudar o código, rode `./autostart.sh` de novo.

### No iPhone
1. Abra no Safari o endereço fixo `http://NOME-DO-MAC.local:8787` (aparece no terminal).
2. Digite o PIN.
3. Compartilhar → "Adicionar à Tela de Início". Abra pelo ícone: tela cheia, deitado.

### Arquivos gerados localmente (não vão para o repositório)
- `data/config.json`: PIN e botões.
- `data/custom-icons/`: ícones enviados pelo editor.
- `server.log`: apps abertos e tentativas de login.

## Autor
**Gustavo Pinheiro de Lima**: ideia, produto, design e desenvolvimento.

## Licença
Todos os direitos reservados. Você pode **ver e baixar** o código para estudo e uso pessoal. Redistribuir, publicar versões modificadas ou usar comercialmente exige autorização por escrito do autor. Detalhes em [LICENSE](LICENSE).
