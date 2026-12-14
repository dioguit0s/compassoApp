import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { dataHoraCurta } from '../src/datasUi';
import {
  adicionarAgenda,
  atualizarAgenda,
  listarAgendas,
  removerAgenda,
  type AgendaExterna,
  type ResumoDaAgenda,
} from '../src/servidor';
import { sincronizarAgora } from '../src/sync';
import { useTema } from '../src/tema';
import { quantas } from '../src/texto';
import { CabecalhoInterno } from '../src/ui/Cabecalho';
import { Botao, Campo, Rotulo } from '../src/ui/Campos';
import { useAlerta } from '../src/ui/Dialogo';
import { Texto } from '../src/ui/Texto';

function descreverResumo(r: ResumoDaAgenda): string {
  const partes = [
    r.criados ? quantas(r.criados, 'novo', 'novos') : null,
    r.atualizados ? quantas(r.atualizados, 'mudou', 'mudaram') : null,
    r.removidos ? quantas(r.removidos, 'saiu', 'saíram') : null,
  ].filter(Boolean);
  return partes.length ? partes.join(', ') : 'nada mudou';
}

/**
 * Agendas do Google acompanhadas pelo link iCal secreto (ADR-0020). Só leitura: o servidor baixa
 * cada uma a cada 15 minutos e os eventos chegam pelo sync como itens comuns, com lembrete e tudo.
 * Esta tela precisa de rede; o link vive só no servidor e não volta para o aparelho.
 */
export default function Agendas() {
  const tema = useTema();
  const alerta = useAlerta();
  const [agendas, setAgendas] = useState<AgendaExterna[] | null>(null);
  const [nome, setNome] = useState('');
  const [url, setUrl] = useState('');
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');

  const carregar = useCallback(async () => {
    try {
      setAgendas(await listarAgendas());
      setErro('');
    } catch (e) {
      setErro((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  /** Roda uma ação no servidor e traz o resultado para o aparelho. */
  async function executar(chave: string, acao: () => Promise<string>) {
    setOcupado(chave);
    setErro('');
    setAviso('');
    try {
      const texto = await acao();
      await sincronizarAgora();
      setAviso(texto);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setOcupado(null);
      await carregar();
    }
  }

  const adicionar = () =>
    executar('nova', async () => {
      const r = await adicionarAgenda(nome.trim(), url.trim());
      setNome('');
      setUrl('');
      return `"${r.agenda.name}" adicionada: ${quantas(r.agenda.events, 'evento', 'eventos')}.`;
    });

  const atualizar = (a: AgendaExterna) =>
    executar(a.id, async () => {
      const r = await atualizarAgenda(a.id);
      return `"${a.name}" atualizada: ${descreverResumo(r.resumo)}.`;
    });

  const remover = (a: AgendaExterna) =>
    alerta(
      'Remover agenda?',
      `Os eventos de "${a.name}" saem do Compasso e vão para a lixeira. A agenda no Google não muda.`,
      [
        {
          text: 'Remover',
          style: 'destructive',
          onPress: () =>
            void executar(a.id, async () => {
              const r = await removerAgenda(a.id);
              return `"${a.name}" removida: ${quantas(r.removidos, 'evento foi', 'eventos foram')} para a lixeira.`;
            }),
        },
        { text: 'Cancelar', style: 'cancel' },
      ],
    );

  return (
    <View style={{ flex: 1, backgroundColor: tema.fundo }}>
      <CabecalhoInterno voltar="Configurações" titulo="Agendas do Google" />
      <ScrollView contentContainerStyle={estilos.tela} keyboardShouldPersistTaps="handled">
        <Texto style={{ fontSize: 12.5, lineHeight: 19, color: tema.texto2 }}>
          Os eventos de uma agenda do Google aparecem aqui e se atualizam sozinhos a cada 15
          minutos. É só leitura: para mudar um evento, mude no Google. Dá para acompanhar várias
          agendas, de contas diferentes.
        </Texto>

        <View style={estilos.bloco}>
          <Rotulo>Agendas acompanhadas</Rotulo>
          {agendas === null ? (
            <Texto style={{ color: tema.sutil, fontSize: 13 }}>{erro ? '—' : 'Carregando…'}</Texto>
          ) : agendas.length === 0 ? (
            <Texto style={{ color: tema.sutil, fontSize: 13 }}>Nenhuma agenda ainda.</Texto>
          ) : (
            agendas.map((a) => (
              <View key={a.id} style={[estilos.linha, { borderBottomColor: tema.divisoria }]}>
                <View style={{ gap: 3 }}>
                  <Texto style={{ fontSize: 14, fontWeight: '600' }}>{a.name}</Texto>
                  <Texto style={{ color: tema.rotulo, fontSize: 11.5 }}>
                    {a.calendar} · {quantas(a.events, 'evento', 'eventos')}
                  </Texto>
                  <Texto style={{ color: tema.rotulo, fontSize: 11.5 }}>
                    {a.lastSyncedAt
                      ? `Atualizada ${dataHoraCurta(new Date(a.lastSyncedAt))}`
                      : 'Ainda não atualizada'}
                  </Texto>
                  {a.lastError ? (
                    <Texto style={{ color: tema.perigo, fontSize: 11.5 }}>
                      Última tentativa falhou: {a.lastError}
                    </Texto>
                  ) : null}
                </View>
                <View style={estilos.inline}>
                  <Botao
                    compacto
                    rotulo={ocupado === a.id ? 'Atualizando…' : 'Atualizar agora'}
                    desativado={ocupado !== null}
                    aoTocar={() => void atualizar(a)}
                  />
                  <Botao
                    compacto
                    perigo
                    rotulo="Remover"
                    desativado={ocupado !== null}
                    aoTocar={() => remover(a)}
                  />
                </View>
              </View>
            ))
          )}
        </View>

        <View style={estilos.bloco}>
          <Rotulo>Adicionar agenda</Rotulo>
          <Texto style={{ fontSize: 12, lineHeight: 18, color: tema.sutil }}>
            No computador, abra o Google Agenda › Configurações › a agenda na lista à esquerda ›
            Integrar agenda, e copie o &quot;Endereço secreto no formato iCal&quot;. Quem tem esse
            link vê a agenda: ele fica só no servidor do Compasso.
          </Texto>
          <Campo
            rotulo="Nome"
            value={nome}
            onChangeText={setNome}
            maxLength={100}
            placeholder="Trabalho"
            accessibilityLabel="Nome da agenda"
          />
          <Campo
            rotulo="Endereço secreto no formato iCal"
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"
            accessibilityLabel="Endereço secreto no formato iCal"
          />
          <Botao
            variante="primario"
            rotulo={ocupado === 'nova' ? 'Baixando a agenda…' : 'Adicionar'}
            desativado={ocupado !== null || !nome.trim() || !url.trim()}
            aoTocar={() => void adicionar()}
          />
        </View>

        {ocupado ? <ActivityIndicator color={tema.ouro} /> : null}
        {aviso ? <Texto style={{ color: tema.texto2, fontSize: 12.5 }}>{aviso}</Texto> : null}
        {erro ? <Texto style={{ color: tema.perigo, fontSize: 12.5 }}>{erro}</Texto> : null}
      </ScrollView>
    </View>
  );
}

const estilos = StyleSheet.create({
  tela: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40, gap: 20 },
  bloco: { gap: 8 },
  inline: { flexDirection: 'row', gap: 8 },
  linha: { paddingVertical: 12, gap: 10, borderBottomWidth: 1 },
});
