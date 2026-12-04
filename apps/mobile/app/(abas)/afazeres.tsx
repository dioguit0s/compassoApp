import type { AfazerLocal } from '@compasso/core/local';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dataHoraCurta } from '../../src/datasUi';
import { useAfazeres } from '../../src/hooks';
import { repositorio } from '../../src/sync';
import { useTema } from '../../src/tema';
import { useAviso } from '../../src/ui/Aviso';
import { Rotulo } from '../../src/ui/Campos';
import { Mais, Seta, Sino } from '../../src/ui/Icones';
import { LinhaDeMarcar } from '../../src/ui/LinhaDeMarcar';
import { BotaoMenu } from '../../src/ui/MenuLateral';
import { Entrada, Texto } from '../../src/ui/Texto';

/**
 * Afazeres (ADR-0019): lista simples, sem esforço nem atributo. O campo fica sempre no topo e o
 * Enter mantém o foco, para despejar várias coisas em sequência. Concluídos ficam recolhidos.
 */
export default function Afazeres() {
  const tema = useTema();
  const router = useRouter();
  const aviso = useAviso();
  const { top } = useSafeAreaInsets();
  const { abertos, concluidos, carregado } = useAfazeres();
  const [novo, setNovo] = useState('');
  const [mostrarConcluidos, setMostrarConcluidos] = useState(false);

  const criar = () => {
    if (!novo.trim()) return;
    repositorio.criarAfazer(novo);
    setNovo('');
  };
  const alternar = (a: AfazerLocal) => {
    const concluir = a.doneAt === null;
    repositorio.concluirAfazer(a.id, concluir);
    // Concluído sai da lista na hora: o desfazer fica à mão para o toque errado.
    if (concluir) {
      aviso({
        texto: `Feito: ${a.title}`,
        acao: {
          rotulo: 'Desfazer',
          aoTocar: () => repositorio.concluirAfazer(a.id, false),
        },
      });
    }
  };
  const limpar = () => {
    const ids = concluidos.map((a) => a.id);
    repositorio.excluirAfazeres(ids);
    aviso({
      texto: ids.length === 1 ? '1 concluído na lixeira' : `${ids.length} concluídos na lixeira`,
      acao: { rotulo: 'Desfazer', aoTocar: () => repositorio.restaurarAfazeres(ids) },
    });
  };
  const linha = (a: AfazerLocal) => (
    <LinhaDeMarcar
      key={a.id}
      titulo={a.title}
      feito={a.doneAt !== null}
      aoMarcar={() => alternar(a)}
      aoAbrir={() => router.push({ pathname: '/afazer', params: { id: a.id } })}
      detalhe={
        a.remindAt && !a.doneAt ? (
          <View style={estilos.quando}>
            <Sino cor={tema.rotulo} />
            <Texto style={{ fontSize: 12, color: tema.rotulo }}>{dataHoraCurta(a.remindAt)}</Texto>
          </View>
        ) : null
      }
    />
  );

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
            Afazeres
          </Texto>
        </View>
        <View
          style={[estilos.campo, { backgroundColor: tema.campo, borderColor: tema.bordaCampo }]}
        >
          <Entrada
            value={novo}
            onChangeText={setNovo}
            placeholder="Novo afazer"
            accessibilityLabel="Novo afazer"
            maxLength={500}
            returnKeyType="done"
            submitBehavior="submit"
            onSubmitEditing={criar}
            style={estilos.entrada}
          />
          <Pressable
            onPress={criar}
            accessibilityRole="button"
            accessibilityLabel="Adicionar afazer"
            accessibilityState={{ disabled: !novo.trim() }}
            style={[estilos.adicionar, { opacity: novo.trim() ? 1 : 0.35 }]}
          >
            <Mais cor={tema.ouroEscuro} tamanho={20} />
          </Pressable>
        </View>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={estilos.lista}>
        {abertos.map(linha)}
        {carregado && !abertos.length ? (
          <Texto style={[estilos.vazio, { color: tema.sutil }]}>
            {concluidos.length
              ? 'Tudo feito por aqui.'
              : 'Escreva acima o que não pode esquecer. Aqui não há esforço nem pontos: é só marcar.'}
          </Texto>
        ) : null}
        {concluidos.length ? (
          <Animated.View layout={LinearTransition.duration(200)} style={estilos.concluidos}>
            <Pressable
              onPress={() => setMostrarConcluidos((v) => !v)}
              accessibilityRole="button"
              accessibilityState={{ expanded: mostrarConcluidos }}
              accessibilityLabel={`Concluídos, ${concluidos.length}`}
              style={estilos.alternar}
            >
              <Rotulo tamanho={10.5}>{`Concluídos (${concluidos.length})`}</Rotulo>
              <View style={{ transform: [{ rotate: mostrarConcluidos ? '-90deg' : '90deg' }] }}>
                <Seta cor={tema.rotulo} />
              </View>
            </Pressable>
            {mostrarConcluidos ? (
              <Pressable onPress={limpar} accessibilityRole="button" style={estilos.limpar}>
                <Texto style={{ fontSize: 12.5, color: tema.ouroEscuro }}>Limpar concluídos</Texto>
              </Pressable>
            ) : null}
          </Animated.View>
        ) : null}
        {mostrarConcluidos ? concluidos.map(linha) : null}
      </ScrollView>
    </View>
  );
}

const estilos = StyleSheet.create({
  topo: { paddingHorizontal: 20, paddingBottom: 14, borderBottomWidth: 1, gap: 12 },
  linha: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 30 },
  campo: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 8 },
  entrada: { flex: 1, fontSize: 15, paddingHorizontal: 13, paddingVertical: 11 },
  adicionar: { width: 48, height: 46, alignItems: 'center', justifyContent: 'center' },
  lista: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 96 },
  quando: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  vazio: { fontSize: 14, lineHeight: 21, textAlign: 'center', padding: 32 },
  concluidos: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
  },
  alternar: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  limpar: { minHeight: 48, justifyContent: 'center' },
});
