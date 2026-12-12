# Auditoria técnica do Mann

**Revisão:** 12/12/2026. **Plataforma única admitida:** Intel Celeron J1800, 2 núcleos/2 threads; 4 GB de RAM física; Ubuntu Server; SSD de 128 GB. Sem GPU dedicada ou aceleração gráfica/de vídeo presumida, processamento remoto adicional, upgrade ou cálculo pesado no cliente. O terminal apenas decodifica/exibe quadros e envia comandos. **[M]** = medido no J1800; **[C]** = calculado; **[P]** = meta proposta; **[H]** = hipótese a validar.

## Síntese executiva

O Mann funciona hoje como **simulador de navegação e direção em mapa**, com viagem guiada automática e direção livre sobre corredores 2D. O MapLibre já apresenta DEM e satélite, mas roda no navegador. A arquitetura atual **não atende** à exigência de simulação integral no servidor. Para o J1800, a opção preferencial a prototipar é um renderizador **2,5D especializado em CPU**, com imagem real de satélite sobre relevo simplificado, uma sessão ativa, física planar no servidor e quadros enviados a um terminal leve. MapLibre/Chromium em software é apenas experimento comparativo. Fotorrealismo 3D completo e 60 FPS/1080p não são metas responsáveis nesse hardware.

**[M] Verificações:** `npm test`: 43/43 passaram; `npm run build`: backend e frontend passaram nas verificações TypeScript e build. O Vite avisou sobre `vite.config.ts` carregado como CommonJS para futuro `configLoader: native` e chunk JS acima de 500 kB. JS principal **1.241,58 kB** (337,69 kB gzip), worker MapLibre **470,82 kB**; `frontend/dist` **1,8 MB**, `backend/dist` **92 kB**. Não há lint configurado. Smoke test: `/api/health` 200 e rota inválida 400. [scripts](../package.json#L1), [servidor](../backend/src/server.ts#L14).

**[M] Hardware observado nesta revisão:** `lscpu` confirmou J1800 com 2 CPUs lógicas e 2 núcleos; `free -h` mostrou **3,7 GiB** utilizáveis, cerca de **2,4 GiB available** naquele instante e swap configurado de 3,7 GiB; `df -h .` mostrou volume raiz de **115 GiB**, **68 GiB usados** e **42 GiB livres**. O backend compilado, amostrado ~1 s após iniciar, tinha **62.736 KiB RSS (~61 MiB)**; o `%CPU` dessa amostra inclui partida e não representa carga sustentada. `ffmpeg`, `chromium`, `glxinfo` e `xvfb-run` não estavam no `PATH`. Não houve benchmark de render, codec, latência ou simultaneidade. O espaço livre efetivo do SSD, e não os 128 GB nominais, limita o cache.

## Arquitetura e estado real

```text
Navegador React/Vite
  UI (App / FreeDriveGame) -> gameLoop + análise de rota / direção livre
  MapLibre WebGL -> raster OSM/Esri/MapTiler + DEM + GeoJSON + marcador SVG
  fetch /api/*
          |
Backend Node HTTP único -> Valhalla, OpenFreeMap, Open-Meteo/Windy,
                           Nominatim, Radio Browser
```

O backend atual é um proxy/agregador HTTP sem banco, fila, autenticação, métricas ou servidor de tiles. O cliente calcula simulação, índice espacial, câmera e mapa WebGL [server.ts](../backend/src/server.ts#L14), [App.tsx](../frontend/src/App.tsx#L8), [FreeDriveGame.tsx](../frontend/src/components/FreeDriveGame.tsx#L231), [GameMap.tsx](../frontend/src/components/GameMap.tsx#L91). Essa distribuição será substituída gradualmente por estado autoritativo e imagem final gerados no J1800; a aplicação atual serve de referência funcional durante a migração.

| Subsistema | Implementado | Incompleto ou ausente |
|---|---|---|
| Viagem guiada | Valhalla `auto`, geometria, manobras, contexto viário, antecipação de curvas, aceleração/frenagem limitadas, tempo simulado e pausa segura [Valhalla](../backend/src/services/valhalla.service.ts#L6), [análise](../frontend/src/game/routeAnalyzer.ts#L151), [velocidade](../frontend/src/game/speedEngine.ts#L44) | É reprodução automática da rota; não há esterço, escolha de faixa, tráfego ou limites legais confiáveis. |
| Direção livre | Teclado, toque, gamepad analógico, ré, direção dependente da velocidade, colisão com corredor e deslizamento [entrada](../frontend/src/game/freeDriveInput.ts#L6), [integração](../frontend/src/game/freeDrive.ts#L109) | Corredor é polilinha plana de largura por classe; não distingue níveis em pontes/viadutos; não há pneus, massa, suspensão ou colisão com obstáculos. |
| Elevação | DEM em tiles com `setTerrain`; perfil da rota por API Open-Meteo; inclinação amostrada no modo livre [camadas](../frontend/src/components/MapLayers.tsx#L60), [perfil](../frontend/src/services/elevationService.ts#L54), [inclinação livre](../frontend/src/components/FreeDriveGame.tsx#L184) | Fontes e resoluções distintas; altura do carro/contato e inclinação lateral não acompanham a malha; amostra livre de 200 m não descreve irregularidades locais. |
| Visual | Mapa, satélite, hillshade, linhas e bordas, câmera chase/orbit, brilho por fase do dia e sobreposição DOM de clima/farol [estilo](../frontend/src/components/GameMap.tsx#L18), [câmera](../frontend/src/components/GameMap.tsx#L120), [ambiente](../frontend/src/game/environment.ts#L19) | Carro é SVG; não há materiais PBR, sombras geométricas, sol astronômico, nuvens volumétricas, edifícios/vegetação 3D ou estrada com pavimento físico. |
| Serviços auxiliares | Busca/reverso geográfico, clima Windy com fallback Open-Meteo, rádio regional, enriquecimento administrativo [clima](../backend/src/services/weather.service.ts#L32), [geocodificação](../backend/src/services/geocoding.service.ts#L5), [rádio](../backend/src/services/radio.service.ts#L12) | Dependência de terceiros e testes de integração reais ausentes. Clima observado é independente do relógio simulado [App](../frontend/src/App.tsx#L6). |
| Qualidade | 43 testes de lógica, TypeScript `strict`, builds reproduzíveis com locks [testes](../tests/driving.test.ts#L1), [configuração TS](../frontend/tsconfig.json#L1) | Sem lint, E2E, captura visual, performance budget, cobertura de falhas de tiles ou teste de carga; fixtures e mocks validam lógica, não disponibilidade externa. |

Os arquivos `.js` de 14 bytes (`"use strict";`) em `frontend/src` e os componentes de uma linha em `frontend/components` são sobras/duplicatas; o Vite parte de `frontend/src/main.tsx`, então não são evidência de módulos funcionais adicionais. Convém confirmar importações antes da limpeza. [entrada](../frontend/src/main.tsx#L1), [arquivo duplicado](../frontend/src/App.js#L1), [componente externo](../frontend/components/GameMap.tsx#L1). A documentação [architecture.md](architecture.md#L3) ainda fala em OSRM como fluxo principal, mas o endpoint usa Valhalla; a implementação deve ser a referência.

## Problemas priorizados para o J1800

| Prioridade / gravidade | Evidência e custo | Intervenção |
|---|---|---|
| **P0 / bloqueante** | Física, câmera e mapa rodam hoje no cliente, com dois ciclos RAF e MapLibre WebGL [App.tsx](../frontend/src/App.tsx#L8), [FreeDriveGame.tsx](../frontend/src/components/FreeDriveGame.tsx#L231), [GameMap.tsx](../frontend/src/components/GameMap.tsx#L120). | Definir sessão autoritativa, protocolo de comandos/quadros e migrar a física para o servidor antes de trabalhar no visual. |
| **P0 / alta** | Dois núcleos precisam atender Ubuntu, rede, APIs, física, rasterização e compressão. Um navegador headless/LLVMpipe também consumiria CPU e RAM. Não há benchmark de FPS. | Prova de uma sessão com cena representativa; limite de CPU/RSS e critério de interrupção. |
| **P0 / alta** | Nominatim público recebe busca e até 12 amostras reversas por rota sem fila global [routingService.ts](../frontend/src/services/routingService.ts#L59), [geocoding.service.ts](../backend/src/services/geocoding.service.ts#L5). O limite público é 1 req/s por aplicação [política oficial](https://operations.osmfoundation.org/policies/nominatim/). | Fila global, cache limitado, amostragem menor; não auto-hospedar Nominatim no J1800. |
| **P1 / alta** | Ruas são buscadas em `Promise.all`, PBF é decodificado no event loop e o cliente reconstrói o índice [roads.service.ts](../backend/src/services/roads.service.ts#L23), [roads.service.ts](../backend/src/services/roads.service.ts#L69), [FreeDriveGame.tsx](../frontend/src/components/FreeDriveGame.tsx#L98). | Processar poucos tiles por vez, priorizar os próximos, limitar bytes e descarregar regiões distantes. |
| **P1 / alta** | Caches de clima, rádio e geocodificação reversa não têm teto; o cache/retentativas de OSRM não são usados pelo fluxo Valhalla [weather.service.ts](../backend/src/services/weather.service.ts#L13), [radio.service.ts](../backend/src/services/radio.service.ts#L4), [geocoding.service.ts](../backend/src/services/geocoding.service.ts#L4), [valhalla.service.ts](../backend/src/services/valhalla.service.ts#L1). | LRU com limite de bytes/entradas e TTL; coalescência e simplificação do caminho de rota. |
| **P1 / média** | Perfil de até 1.000 elevações abre até 10 lotes paralelos sem cache no backend [elevationService.ts](../frontend/src/services/elevationService.ts#L14), [elevationService.ts](../frontend/src/services/elevationService.ts#L54), [elevation.service.ts](../backend/src/services/elevation.service.ts#L3). | Menos amostras para direção, 1–2 lotes simultâneos, cache espacial pequeno; DEM visual apenas sob demanda. |
| **P1 / média** | Colisão usa corredor 2D de largura estimada e ponto central, sem níveis viários [freeDrive.ts](../frontend/src/game/freeDrive.ts#L17), [freeDrive.ts](../frontend/src/game/freeDrive.ts#L82). | Via com altitude/nível quando disponível; fallback plano explícito para pontes, túneis e DEM insuficiente. |
| **P2 / média** | `Number(null)` aceita ausência de coordenada como zero em alguns endpoints [weather.routes.ts](../backend/src/routes/weather.routes.ts#L3), [roads.routes.ts](../backend/src/routes/roads.routes.ts#L4). | Validar presença e faixa antes de consultas externas. |
| **P2 / média** | Satélite/DEM externos possuem cobertura, licença e cota próprias; fallback Esri depende de checksum [mapConfig.ts](../frontend/src/services/mapConfig.ts#L14), [esriImagery.ts](../frontend/src/services/esriImagery.ts#L7). | Verificar permissão de composição/transmissão e regras de cache por provedor; o servidor de tiles OSM proíbe prefetch em massa [política oficial](https://operations.osmfoundation.org/policies/tiles/). |

## Arquitetura recomendada sob a restrição permanente

```text
Terminal leve: exibir quadros + HUD simples + enviar comandos
     | comando com sequência/timestamp; quadro com ID
J1800 / Ubuntu Server
  sessão/API -> fila curta -> física fixa 30 Hz -> estado/câmera
                                  -> mundo 2,5D em tiles ativos
                                  -> rasterização CPU 10 FPS
                                  -> compressão leve -> terminal
  cache limitado RAM/SSD <- provedores geográficos existentes
```

**[P] Uma sessão ativa com vídeo por vez.** Sessões adicionais multiplicam quase linearmente rasterização e compressão. O servidor guarda o estado autoritativo; aceita apenas comandos recentes com sequência, limita a fila e zera aceleração/esterço após desconexão. O quadro velho é descartado, não atrasa a física. HUD/navegação saem a 5–10 Hz. O cliente decodifica/exibe imagens ou vídeo e coleta entrada; isso é trabalho inerente a um terminal, não transferência de simulação. Rádio pode continuar como reprodução de mídia no terminal.

**Render por software.** Preferir heightfield 2,5D com satélite como textura, céu/horizonte e chão amostrados em blocos ou colunas; carro como sprite pré-renderizado ou malha mínima; poucos objetos próximos. Evitar shaders PBR, shadow maps, transparências volumétricas, muitas extrusões e múltiplas cópias do framebuffer. Dia/noite por transformação de cor; neblina simples esconde o LOD distante. Limitar pitch baixo, pois DEM regional não descreve pista, guias ou fachadas. As imagens reais fornecem cor e detalhe à distância, mas não criam geometria fotográfica.

**Tiles, LOD e descarte.** Carregar primeiro o tile central, depois faixa à frente da câmera; cancelar pedidos obsoletos. Perto: textura/altura detalhadas dentro da resolução original. Médio: grade decimada. Longe: tile de menor zoom ou cor média. Fora do frustum: não rasterizar. Reutilizar buffers, manter anel curto, descarregar imagem/DEM/vias ao sair do raio. O cache atual de vias tem 120 tiles/10 min por contagem [roads.service.ts](../backend/src/services/roads.service.ts#L46); a nova política precisa limitar **bytes** também. Cache no SSD é permitido apenas conforme licença e cabe no espaço livre real.

| Alternativa | Avaliação na máquina fixa | Decisão |
|---|---|---|
| **Rasterizador 2,5D CPU especializado** | Controla pixels, memória, LOD e trabalho por quadro; custa implementação e benchmark. | **Protótipo preferencial.** |
| **MapLibre/Chromium headless com Mesa LLVMpipe e captura** | Reutiliza o mapa, mas navegador e WebGL são executados por software, seguidos de captura e codec. [LLVMpipe](https://docs.mesa3d.org/drivers/llvmpipe.html) usa CPU até para shaders/triângulos. | **Comparação experimental**, não arquitetura presumida. |
| **Three.js/Godot no servidor sem GPU** | Pipeline 3D genérico e captura competem com Ubuntu e APIs nos dois núcleos. | **Descartado como base** salvo benchmark contrário. |
| **MapLibre/WebGL no terminal** | Faz o cálculo gráfico pesado no cliente, vedado pela restrição. | **Descartado.** |

**Transporte.** Comparar JPEG/MJPEG por quadro (simples, pouca espera, mais rede) com H.264 por encoder **de software** somente se benchmark provar custo aceitável. FFmpeg é open source [documentação](https://ffmpeg.org/ffmpeg-codecs.html), mas não está instalado no ambiente auditado; nenhum codec ou Quick Sync está confirmado. Fila de no máximo um quadro; adaptar qualidade, FPS e resolução. Compressão forte demais remove o detalhe que torna o satélite atraente. Mesmo como terminal, o navegador precisa decodificar quadros; se nem isso for permitido, visualização remota é inviável.

**Dados reais.** O código usa PBF OpenFreeMap para `transportation` [roads.service.ts](../backend/src/services/roads.service.ts#L23), satélite Esri/MapTiler e DEM Terrarium/MapTiler [mapConfig.ts](../frontend/src/services/mapConfig.ts#L6), além de Open-Meteo GLO-90 para inclinação [elevation.service.ts](../backend/src/services/elevation.service.ts#L3). GLO-90 tem resolução de 90 m [documentação oficial](https://open-meteo.com/en/docs/elevation-api): permite relevo regional, não contato preciso de pneus. Edifícios podem ser sprites ou poucas extrusões próximos; árvores distantes já aparecem na imagem. Imagem de satélite contém sombras e telhados, de modo que objetos extrudados podem duplicar formas. Licença de uso dos tiles em quadros transmitidos deve ser verificada antes de produção.

**Limite para serviços externos.** As APIs externas descritas acima são dependências **existentes**, não recursos de CPU adicionais propostos para a nova simulação. Para cumprir uma interpretação estrita de execução somente no J1800, a arquitetura alvo não deve depender de roteamento remoto: trabalhar inicialmente em uma **área piloto delimitada**, com grafo viário pequeno importado/permitido e busca local simples de caminhos, ou preservar apenas rotas previamente fornecidas pelo usuário. Imagens e DEM podem ser recebidos como **dados**, sujeitos a licença e cache limitado; sem acesso externo, a experiência fica restrita aos tiles já autorizados e armazenados dentro do orçamento de SSD. Não é viável assumir cobertura mundial offline nem um servidor Valhalla/Nominatim completo nessa máquina. A disponibilidade global atual, que depende de provedores de roteamento/geocodificação, não pode ser prometida como capacidade exclusivamente local.

## Física veicular eficiente no servidor

Hoje o modo livre usa aceleração constante, arrasto simples, gravidade por declive e bicicleta cinemática de entre-eixos 2,4 m, com subpassos de até 25 ms [freeDrive.ts](../frontend/src/game/freeDrive.ts#L109). O modo guiado tem motor de velocidade próprio [speedEngine.ts](../frontend/src/game/speedEngine.ts#L44). Três veículos diferem apenas em velocidade máxima, aceleração e frenagem [vehicle.ts](../frontend/src/types/vehicle.ts#L1). Há ré e direção analógica, mas não massa, inércia lateral, torque, marcha, aderência ou suspensão física.

**[P] Física fixa a 30 Hz (33,3 ms), imagem a 10 FPS inicial (100 ms), HUD a 5–10 Hz.** O passo fixo usa acumulador limitado e no máximo dois subpassos de recuperação; atraso reduz quadros em vez de deixar simulação ilimitada. Estado em metros locais: posição, velocidade longitudinal/lateral, rumo e guinada. Bicicleta dinâmica planar com dois contatos, força lateral saturada por atrito, massa/inércia e transferência aproximada de peso; torque/marchas em tabelas pequenas, arrasto `0,5ρCdAv²` e resistência ao rolamento. Freio e acelerador têm prioridade definida. DEM suavizado fornece inclinação; a altura visual interpola a mesma amostra. Se os dados não bastarem, preservar carro em via plana. Suspensão pode ser animação visual de baixa frequência; quatro corpos rígidos/contatos por roda ficam fora do orçamento inicial.

**[P] Física por tick p95 <2 ms e p99 <5 ms para um carro**, incluindo consulta local à via. São critérios, não medições. Câmera interpola entre estados no instante da renderização. Testes numéricos: distância de frenagem, raio de curva, sub/sobresterço, declive, aderência sob chuva, queda de quadros e independência de FPS. Viagem guiada pode se tornar autopiloto sobre o mesmo veículo após preservar os 43 testes atuais.

## Orçamentos: medição versus proposta

**[M]** RAM visível 3,7 GiB, disco livre 42 GiB, backend recém-iniciado ~61 MiB RSS. **Não medidos:** CPU sustentada de API, FPS de render, custo de codec, latência de comando, banda e RSS sob carga.

| Recurso | Orçamento **[P]** | Critério |
|---|---|---|
| CPU agregada Mann | ≤**1,4 núcleo médio**, picos ≤**1,7 núcleo** curtos; reservar ≥**0,6 núcleo** médio para Ubuntu, rede e variação. | Dois núcleos sem SMT; carga sustentada perto de 200% causa fila. Medir por processo/cgroup. |
| CPU por função | Render+compressão ≤**0,9 núcleo**; APIs/tiles ≤**0,3**; física/estado ≤**0,1**; margem interna **0,1**. | Soma 1,4 núcleo; reduzir pixels/FPS se estourar. |
| RAM | Reservar **1,0 GiB** para SO/serviços, **0,5 GiB** de page cache, **0,7 GiB** de folga; Mann ≤**1,5 GiB RSS agregado**: API ≤350 MiB, render/codec ≤700 MiB, dados/cache ativos ≤250 MiB, outros ≤200 MiB. | Total ≈3,7 GiB; medir PSS para evitar dupla contagem de memória compartilhada. Swap não é capacidade de render. |
| SSD | Cache de dados ≤**4 GiB**, assets locais ≤**2 GiB**, logs ≤**0,5 GiB** com rotação; parar cache abaixo de **15 GiB livres**. | O volume está com 42 GiB livres, não 128 GB. Respeitar regras dos provedores. |
| Sessões | **1 sessão com vídeo** ativa. | Segunda só após ensaio simultâneo mantendo reserva do SO; de outro modo, fila. |
| Resolução/FPS | Iniciar **640×360/10 FPS**; tentar **854×480/12–15 FPS** só com margem; degradar a **480×270/8 FPS**. Física continua 30 Hz. | 720p/30, 1080p e 60 FPS não são promessas. Adaptar por carga. |
| Latência | Fila de vídeo ≤1 quadro; render+compressão p95 ≤**80 ms** em 640×360; comando→estado p95 ≤**50 ms** local; comando→imagem ≤**200 ms** em rede local. | Rede externa pode exceder. Separar medidas de rede, fila, física e encoder. |
| Cache RAM de mundo | Imagem/DEM decodificados ≤**128 MiB**, vias/índices ≤**64 MiB**, dentro dos 250 MiB de dados ativos. | Limitar por bytes e manter apenas tiles vistos/próximos. |

**[C] Piso de custo de pixels:** 640×360×4 bytes ≈**0,88 MiB/quadro**, **8,79 MiB/s** a 10 FPS; 854×480 a 15 FPS ≈**23,44 MiB/s**; 1280×720 a 30 FPS ≈**105,47 MiB/s**. Isso é somente escrita/leitura bruta de um framebuffer RGBA; amostragem de textura, composição, cópias e compressão aumentam o trabalho. Tile RGBA 256² ocupa **256 KiB** decodificado; 100 tiles ≈**25 MiB** sem índices e cópias. [C] 10 FPS significa 100 ms por quadro, de modo que 80 ms de render+compressão deixa margem estreita. Os valores **[P]** precisam de prova no J1800.

**Ensaio de aceitação:** fixture local de 1 km² com satélite, DEM, vias e poucos objetos; 10 min dirigindo e 30 min parado. Coletar p50/p95/p99 de física, render, codec, comando→estado, comando→quadro, CPU/PSS/RSS, swap, disco e bytes de rede. Testar 640×360/10 e 854×480/15 com uma sessão. Duas sessões somente depois, sem carga nos serviços públicos. **Interromper ou degradar** se houver swap sustentado, uso de CPU acima do teto, fila crescente ou p95 acima do orçamento.

## Funcionalidades inviáveis e substitutos

| Pretensão | Viabilidade no J1800 | Alternativa econômica |
|---|---|---|
| Mundo aberto 3D fotorrealista, PBR, sombra dinâmica e vegetação densa | **Não recomendada [H]** em software; nenhum FPS comprovado. | Satélite real sobre relevo 2,5D, poucos sprites/objetos próximos, sombras pintadas e neblina. |
| 1080p/60 ou 720p/30 para várias pessoas | **Fora do orçamento proposto [H]**. | Uma sessão a 640×360/10 inicial; resolução/FPS adaptativos com física a 30 Hz. |
| Quatro rodas rígidas, pneus complexos e colisão volumétrica da cidade | **Custo e dados insuficientes [H]**. | Bicicleta dinâmica 2D, dois contatos, aderência/carga aproximadas e carro visual simples. |
| Edifícios e árvores 3D por toda a vista | **Custo proporcional a pixels/polígonos [H]**. | Satélite à distância, sprites/extrusões escassos perto, LOD agressivo. |
| Roteamento/geocodificação globais auto-hospedados no mesmo SSD | **Incompatíveis com o orçamento operacional [H]** sem reduzir muito a área. | Provedores já utilizados, com fila/cache limitado/fallback; se externos forem vedados no futuro, restringir região e reavaliar. |

## Roadmap reformulado

| Fase | Entrega e porta de saída | Complexidade |
|---|---|---|
| **0 — medir e proteger** | Registrar CPU/RAM/swap/SSD do Ubuntu e API, validar parâmetros, limitar caches/filas e obter licenças; manter 43 testes/build. **Saída:** serviço com folga reservada. | Baixa–média. |
| **1 — estado autoritativo e área piloto** | Mover entrada/física planar para backend a 30 Hz, protocolo de comandos e estados; terminal sem física. Definir grafo viário local pequeno ou rotas pré-fornecidas, sem novo serviço remoto de cálculo. Preservar modos guiado/livre na área piloto. **Saída:** física p95 <2 ms, comando→estado <50 ms local. | Média–alta. |
| **2 — prova de render CPU** | Cena piloto 2,5D em 640×360/10 e comparação curta com MapLibre/LLVMpipe headless; captura e JPEG. **Saída:** 10 min dentro de CPU/RAM e sem swap. Se falhar: 480×270/8 ou quadros apenas quando mudar a vista. | Alta/risco alto. |
| **3 — tiles e aparência** | Satélite/DEM sob demanda, prioridade pelo rumo, LOD, frustum culling, descarte e cache por bytes; poucos objetos, céu/neblina/dia-noite baratos. **Saída:** 30 min sem crescimento de RSS e SSD acima do piso. | Alta. |
| **4 — dirigibilidade** | Bicicleta dinâmica, torque/marchas aproximados, chuva/aderência, frenagem, câmera interpolada; autopiloto guiado gradualmente. **Saída:** testes numéricos e orçamento de física mantidos. | Média–alta. |
| **5 — terminal e operação** | Teste JPEG/MJPEG versus codec de software, adaptação de qualidade, HUD, reconexão, sessão única, métricas e limpeza de cache/logs. **Saída:** latência e reservas demonstradas no J1800 por sessão prolongada. | Média–alta. |

**Primeiras intervenções:** medir base operacional; limitar filas/caches e requests externos; especificar estado autoritativo e passo fixo; prototipar uma cena 2,5D em 640×360; medir render+compressão antes de detalhar objetos. Conservar navegação, controles, rádio, clima e modos guiado/livre como requisitos de paridade, com fallback quando faltarem dados 3D.

## Limites desta revisão

CPU, RAM e espaço livre foram observados, mas **renderização por software e simulação integral no servidor não foram implementadas nem medidas**. FPS, 1,4 núcleo, 1,5 GiB e latência são metas que podem falhar. Se reduzir resolução, FPS, alcance e objetos ainda não atingir os critérios, a experiência possível será navegação com quadros pouco frequentes, não direção 3D responsiva. Não há base para prometer fotorrealismo completo em tempo real nesse hardware.
