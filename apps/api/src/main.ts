import { serve } from '@hono/node-server';
import { AtualizadorDeAgendas } from './agendas';
import { criarApp } from './app';
import { lerConfig } from './config';
import { Banco } from './db/banco';

const config = lerConfig();
const banco = new Banco(config.databaseUrl);
const agendas = new AtualizadorDeAgendas(banco);
const app = criarApp(banco, config, agendas);
agendas.iniciar(config.agendasIntervaloMinutos);

const servidor = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Compasso API ouvindo na porta ${info.port}`);
});

for (const sinal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sinal, () => {
    agendas.parar();
    servidor.close();
    void banco.fechar().then(() => process.exit(0));
  });
}
