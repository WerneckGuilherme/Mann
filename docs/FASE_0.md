# Fase 0 — infraestrutura do Mann

Data: 12/12/2026. Escopo: API atual, cache, controle de provedores, observabilidade e verificações. Nenhum motor físico ou gráfico foi introduzido; MapLibre e a interface continuam em uso.

## Alterações

- `/internal/metrics` exporta texto Prometheus com CPU do processo em núcleos, RAM total/livre do host, RSS, heap usado/total, memória externa, atraso p99 do event loop, requisições ativas, contagem e soma de duração por rota/método/status e filas externas. Caminhos desconhecidos são agregados como `other`, sem valores de query ou coordenadas nos rótulos. A rota é acessível por loopback ou, remotamente, com `Authorization: Bearer <MANN_METRICS_TOKEN>`; não libera CORS. Configure o scrape existente para `http://127.0.0.1:3001/internal/metrics` se o Prometheus roda na mesma máquina, ou defina o token de `backend/.env.example` se acessar pela rede. Sem token, acesso remoto recebe 403.
- Cache LRU com limite de entradas, bytes estimados via JSON e TTL: rotas Valhalla e OSRM 32/12 MiB/10 min; vias 80/32 MiB/10 min; clima 256/2 MiB/10 min; rádio 64/4 MiB/20 min; buscas geográficas 128/2 MiB/24 h; geocodificação reversa 512/1 MiB/24 h; elevação 4096 pontos/0,5 MiB/24 h. O cache do navegador para localização e ancestrais Esri também recebeu tetos de entradas, bytes e TTL. A contagem de bytes é estimativa da representação em memória, não medição exata do heap.
- Requisições externas gerais: quatro simultâneas e fila de 24. Tiles viários: duas simultâneas e fila de 12, com resposta individual limitada a 2 MiB. A fila cheia falha em vez de acumular trabalho sem limite. Chamadas iguais de rotas, clima e geocodificação em andamento são coalescidas. Elevação consulta somente pontos ausentes do cache; o perfil no navegador processa lotes sequencialmente. A fila geral e a de tiles são independentes, portanto até seis chamadas de rede podem coexistir.
- Nominatim público: uma única fila para busca e reverso, início de chamadas espaçado por 1,1 s, fila de oito, timeout de 8 s, cache e coalescência. A amostragem administrativa de uma rota foi reduzida de até 12 para até quatro pontos. O endereço do provedor permanece configurável por `NOMINATIM_BASE_URL`. A [política oficial](https://operations.osmfoundation.org/policies/nominatim/) exige no máximo 1 requisição/s por aplicação, identificador HTTP, atribuição e cache; consultas periódicas e sistemáticas são desencorajadas. O modo livre ainda pode pedir localização administrativa enquanto se move, dentro desses limites, e requer revisão antes de uso multiusuário ou de rastreamento contínuo. Não usar esta configuração como serviço genérico de geocodificação.
- Coordenadas ausentes agora retornam 400 em clima, rádio, vias e geocodificação reversa. Busca geográfica é limitada a 200 caracteres. Pares de elevação incompletos retornam 400. Respostas externas agora têm teto de leitura mesmo sem `Content-Length`: 16 MiB para rotas, 2 MiB para tiles, 1 MiB para rádio, 512 KiB para Nominatim, 256 KiB para clima e 64 KiB para elevação. Timeouts já presentes em Valhalla, Open-Meteo, Windy, elevação e Radio Browser continuam; Nominatim ganhou timeout próprio. O fallback de clima Windy→Open-Meteo e as respostas de erro existentes foram mantidos.
- ESLint com regras de variáveis não usadas e erros sintáticos básicos, mais `.editorconfig` para UTF-8/LF e indentação de dois espaços, `npm run lint`, `npm run typecheck` e `npm run benchmark`. Produção inicia a API com heap V8 limitado a 256 MiB; o limite total de 1,5 GiB vale para o Mann agregado e ainda depende de supervisão externa/cgroup quando novos processos forem introduzidos. Os limites de CPU propostos (1,4 núcleo médio) aparecem como métrica de orçamento, mas não são impostos por esta etapa.

## Comparação medida

Benchmark: `npm run benchmark`, Node compilado em `127.0.0.1`, 200 pedidos HTTP sequenciais (100 `/api/health`, 100 `/api/route` sem parâmetros), sem chamadas de provedores. O estado anterior foi extraído de `HEAD`, compilado separadamente e executado com o mesmo script. Uma execução do estado anterior e a última execução do estado posterior, na mesma máquina, sob carga ambiente variável; execuções posteriores adicionais variaram de 262,5 a 286,3 req/s. Números são indicativos, não uma afirmação de ganho de throughput.

| Medida | Antes | Depois |
|---|---:|---:|
| Testes automatizados | 43 | 50 |
| RSS ao iniciar | 62,8 MiB | 63,1 MiB |
| RSS após 200 pedidos | 65,8 MiB | 66,4 MiB |
| Throughput local | 286,7 req/s | 262,5 req/s |
| Latência p50 | 2,95 ms | 3,30 ms |
| Latência p95 | 6,92 ms | 7,57 ms |
| Lint | inexistente | passou |
| Build e tipos | passaram | passaram |

O consumo adicional de ~0,6 MiB RSS após a carga é compatível com instrumentação e estruturas novas; esta medição não isola a causa. O build do frontend continua com JS principal de ~1.241,6 kB, worker MapLibre de 470,82 kB e avisos do Vite sobre o arquivo de configuração e chunk acima de 500 kB. O benchmark não mede latência externa, cache quente, concorrência real, rádio, tiles, renderização, FPS ou CPU sustentada; esses resultados não provam o orçamento de 70% CPU. `npm audit fix` eliminou duas vulnerabilidades críticas nas dependências de desenvolvimento `concurrently`/`shell-quote`; `npm audit` terminou sem vulnerabilidades reportadas.

## Verificações executadas

`npm test` (50/50), `npm run build`, `npm run lint`, `npm run typecheck`, `npm run benchmark`, `git diff --check` e `npm audit`. TypeScript estrito passou em backend e frontend. Os testes novos cobrem expulsão por quantidade/bytes/TTL, fila saturada, formato das métricas, coalescência e espaçamento de Nominatim, e reuso de pontos de elevação e rejeição de respostas grandes sem `Content-Length`. Não foi feito teste visual em navegador nem teste de integração real com provedores.

## Pendências e riscos

- Confirmar em ambiente de produção os requisitos de atribuição, licenciamento, cache e cotas de cada provedor, especialmente uso de Esri/MapTiler em futuros quadros enviados pelo servidor. Nenhum cache persistente de tiles foi adicionado.
- Medir CPU sustentada, RSS agregado, event loop, p95/p99 sob tráfego real e comportamento do Nominatim com usuários simultâneos. Prometheus deve alertar antes de 1,4 núcleo médio e 1,5 GiB RSS agregado; a métrica atual de CPU é do processo da API e depende do intervalo entre scrapes.
- O backend não executa ainda simulação ou renderização. A infraestrutura desta fase não demonstra viabilidade de 640×360/10 FPS no J1800. A migração autoritativa, benchmark de física/render e o limite agregado por cgroup ficam para fases posteriores.
- A fila limita concorrência e tamanho, mas não garante uma latência total de espera sob pico. Antes de produção multiusuário, definir política de admissão por sessão e revisar pesquisas reversas periódicas conforme a política do Nominatim.
