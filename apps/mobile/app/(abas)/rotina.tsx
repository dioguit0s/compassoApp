import { diasDaSemana, nomeCurtoDoDia, partesDoDia, type Dia } from '@compasso/core';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { partesDoTitulo } from '../../src/datasUi';
import { useHoje, useRotina } from '../../src/hooks';
import { repositorio } from '../../src/sync';
import { FOLGA_DO_FAB, useTema } from '../../src/tema';
import { Botao } from '../../src/ui/Campos';
import { Emblema, Sino } from '../../src/ui/Icones';
import { LinhaDeMarcar } from '../../src/ui/LinhaDeMarcar';
import { BotaoMenu } from '../../src/ui/MenuLateral';
import { Texto } from '../../src/ui/Texto';

/**
 * Rotina diária (ADR-0019): os passos do dia, para marcar. Amanhã a lista volta desmarcada. A
 * faixa mostra a semana corrente: dias passados ainda podem ser marcados (quem dorme depois da
 * meia-noite), futuros são só para consulta. Nada aqui conta sequência nem cobra o que não foi
 * feito.
 */
export default function Rotina() {
  const tema = useTema();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const hoje = useHoje();
  const [dia, setDia] = useState<Dia>(hoje);
  // Virou o dia com o app aberto: a tela acompanha.
  useEffect(() => setDia(hoje), [hoje]);
  const { passos, feitos, total, semPassos, carregado } = useRotina(dia);
  const futuro = dia > hoje;

  return (
    <View style={{ flex: 1, backgroundColor: tema.fundo }}>
      <View
        style={[
          estilos.topo,
          { paddingTop: top + 14, backgroundColor: tema.cabecalho, borderBottomColor: tema.borda },
        ]}
      >
        <View style={estilos.linha}>
          <BotaoMenu />
          <Texto cinzel style={{ fontSize: 20, fontWeight: '700', flex: 1 }}>
            Rotina
          </Texto>
          {total ? (
            <Texto cinzel style={{ fontSize: 13, color: tema.moedaTexto }}>
              {feitos} de {total}
            </Texto>
          ) : null}
        </View>
        <View style={estilos.semana}>
          {diasDaSemana(hoje).map((d) => {
            const ativo = d === dia;
            const { semana, data } = partesDoTitulo(d);
            return (
              <Pressable
                key={d}
                onPress={() => setDia(d)}
                accessibilityRole="button"
                accessibilityLabel={`${semana}, ${data}${d === hoje ? ', hoje' : ''}`}
                accessibilityState={{ selected: ativo }}
                style={[
                  estilos.dia,
                  {
                    backgroundColor: ativo ? tema.ouro : 'transparent',
                    borderColor: ativo ? tema.ouro : d === hoje ? tema.ouroClaro : 'transparent',
                  },
                ]}
              >
                <Texto style={{ fontSize: 11, color: ativo ? tema.sobreOuro : tema.rotulo }}>
                  {nomeCurtoDoDia(d)}
                </Texto>
                <Texto
                  cinzel
                  style={{
                    fontSize: 14,
                    fontWeight: '600',
                    color: ativo ? tema.sobreOuro : tema.texto2,
                  }}
                >
                  {partesDoDia(d).dia}
                </Texto>
              </Pressable>
            );
          })}
        </View>
      </View>
      {!carregado ? null : semPassos ? (
        <View style={estilos.vazio}>
          <Emblema />
          <Texto cinzel style={{ fontSize: 20, fontWeight: '600', textAlign: 'center' }}>
            Monte a sua rotina
          </Texto>
          <Texto style={[estilos.textoVazio, { color: tema.sutil }]}>
            O que você quer fazer todo dia, ou em certos dias da semana. A lista volta desmarcada a
            cada manhã.
          </Texto>
          <Botao rotulo="Criar o primeiro passo" aoTocar={() => router.push('/passo')} />
        </View>
      ) : (
        // A chave troca a lista inteira com o dia, em vez de animar a diferença entre dois dias.
        <ScrollView key={dia} contentContainerStyle={estilos.lista}>
          {passos.map((p) => (
            <LinhaDeMarcar
              key={p.id}
              titulo={p.title}
              feito={p.feito}
              somenteLeitura={futuro}
              aoMarcar={() => repositorio.marcarPasso(p.id, dia, !p.feito)}
              aoAbrir={() => router.push({ pathname: '/passo', params: { id: p.id } })}
              antes={
                <View style={estilos.hora}>
                  <Texto cinzel style={{ fontSize: 13, lineHeight: 21, color: tema.rotulo }}>
                    {p.time ?? '–'}
                  </Texto>
                  {p.notify ? <Sino cor={tema.inativo} tamanho={11} /> : null}
                </View>
              }
            />
          ))}
          {total ? null : (
            <Texto style={[estilos.textoVazio, { color: tema.sutil, paddingVertical: 40 }]}>
              Nada na rotina de {partesDoTitulo(dia).semana}.
            </Texto>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const estilos = StyleSheet.create({
  topo: { paddingHorizontal: 20, paddingBottom: 10, borderBottomWidth: 1, gap: 12 },
  linha: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 30 },
  semana: { flexDirection: 'row', gap: 4, marginHorizontal: -6 },
  dia: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  lista: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: FOLGA_DO_FAB },
  hora: { width: 46, alignItems: 'flex-start', gap: 2 },
  vazio: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 40,
  },
  textoVazio: { fontSize: 14, lineHeight: 21, textAlign: 'center' },
});
