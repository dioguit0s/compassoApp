import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useTema } from '../tema';
import { CaixaDeMarcar } from './Icones';
import { Texto } from './Texto';

/**
 * Linha de checklist (rotina e afazeres, ADR-0019): a caixa marca, o resto da linha abre a edição.
 * Fica sobre o pergaminho, sem o cartão dourado do item pontuável: marcar aqui não vale pontos.
 */
export function LinhaDeMarcar({
  titulo,
  feito,
  aoMarcar,
  aoAbrir,
  antes,
  detalhe,
  somenteLeitura = false,
}: {
  titulo: string;
  feito: boolean;
  aoMarcar: () => void;
  aoAbrir: () => void;
  /** Coluna à esquerda do título (o horário do passo). */
  antes?: ReactNode;
  /** Linha de baixo (quando avisa). */
  detalhe?: ReactNode;
  /** Dia futuro da rotina: mostra, mas não marca. */
  somenteLeitura?: boolean;
}) {
  const tema = useTema();
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(140)}
      layout={LinearTransition.duration(200)}
      style={[estilos.linha, { borderBottomColor: tema.divisoria }]}
    >
      <Pressable
        onPress={somenteLeitura ? undefined : aoMarcar}
        accessibilityRole="checkbox"
        accessibilityLabel={titulo}
        accessibilityState={{ checked: feito, disabled: somenteLeitura }}
        style={[estilos.caixa, { opacity: somenteLeitura ? 0.35 : 1 }]}
      >
        <CaixaDeMarcar marcada={feito} tamanho={22} />
      </Pressable>
      <Pressable
        onPress={aoAbrir}
        accessibilityRole="button"
        accessibilityLabel={`Editar ${titulo}`}
        style={({ pressed }) => [estilos.corpo, { opacity: pressed ? 0.6 : 1 }]}
      >
        {antes}
        <View style={{ flex: 1, gap: 3 }}>
          <Texto
            style={{
              fontSize: 15,
              lineHeight: 21,
              color: feito ? tema.sutil : tema.texto,
              textDecorationLine: feito ? 'line-through' : 'none',
            }}
          >
            {titulo}
          </Texto>
          {detalhe}
        </View>
      </Pressable>
    </Animated.View>
  );
}

const estilos = StyleSheet.create({
  linha: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: 1 },
  // 48 de largura: alvo de toque confortável sem empurrar o texto.
  caixa: { width: 48, minHeight: 50, alignItems: 'center', paddingTop: 14, marginLeft: -13 },
  corpo: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 14 },
});
