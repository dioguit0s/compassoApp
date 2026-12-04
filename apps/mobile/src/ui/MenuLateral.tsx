import { iniciais, nomeDoPeriodo } from '@compasso/core';
import { perfil } from '@compasso/core/local';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { usePathname, useRouter, type Href } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import {
  BackHandler,
  Image,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ColorValue,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { db } from '../db';
import { useAfazeres, useGrade, useHoje, useRotina } from '../hooks';
import { useTema } from '../tema';
import { Menu } from './Icones';
import {
  IconeAfazeres,
  IconeCalendario,
  IconeConfiguracoes,
  IconeGrade,
  IconeHoje,
  IconeLixeira,
  IconePerfil,
  IconeRecompensas,
  IconeRotina,
} from './IconesAbas';
import { Texto } from './Texto';

const Contexto = createContext<() => void>(() => {});

/** Faixa da borda esquerda em que arrastar abre o menu. */
const BORDA = 28;
/** Deslocamento mínimo para o gesto ser um arrasto, e não um toque. */
const FOLGA = 10;
/** Velocidade (px/ms) a partir da qual um arremesso decide sozinho se abre ou fecha. */
const ARREMESSO = 0.3;
const ABRIR = { duration: 260, easing: Easing.out(Easing.cubic) };
const FECHAR = { duration: 190, easing: Easing.in(Easing.cubic) };

const SECOES = {
  '/': 'Hoje',
  '/calendario': 'Calendário',
  '/rotina': 'Rotina',
  '/afazeres': 'Afazeres',
  '/recompensas': 'Recompensas',
  '/perfil': 'Perfil',
} as const;
type Secao = keyof typeof SECOES;

/**
 * A seção aberta nas abas. Com uma folha por cima (captura, passo), o caminho é o da folha: vale a
 * última seção, que é a que continua visível atrás dela.
 */
export function useSecaoAtual(): Secao {
  const caminho = usePathname();
  const [secao, setSecao] = useState<Secao>('/');
  if (caminho !== secao && caminho in SECOES) setSecao(caminho as Secao);
  return secao;
}

/**
 * Menu lateral (ADR-0019): todas as seções do app num painel que desliza da esquerda, por cima das
 * abas. Abre pelo botão dos cabeçalhos ou arrastando da borda (no Android com navegação por
 * gestos a borda é do sistema, então o botão é o caminho garantido); fecha no véu, arrastando de
 * volta ou pelo voltar do aparelho. O painel só existe na árvore enquanto aparece, para o leitor
 * de tela não passar por ele fechado. As durações respeitam "reduzir movimento" (reanimated).
 */
export function ProvedorDeMenu({ children }: { children: ReactNode }) {
  const tema = useTema();
  const { width } = useWindowDimensions();
  const largura = Math.min(304, Math.round(width * 0.82));
  const [visivel, setVisivel] = useState(false);
  const progresso = useSharedValue(0);

  const abrir = useCallback(() => {
    Keyboard.dismiss();
    setVisivel(true);
    progresso.set(withTiming(1, ABRIR));
  }, [progresso]);
  const fechar = useCallback(() => {
    progresso.set(
      withTiming(0, FECHAR, (terminou) => {
        'worklet';
        if (terminou) scheduleOnRN(setVisivel, false);
      }),
    );
  }, [progresso]);

  useEffect(() => {
    if (!visivel) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      fechar();
      return true;
    });
    return () => sub.remove();
  }, [visivel, fechar]);

  const [gestoAbrir, gestoFechar] = useMemo(() => {
    const horizontal = (dx: number, dy: number) => Math.abs(dx) > Math.abs(dy) * 1.6;
    const soltar = (vx: number, posicao: number) =>
      (Math.abs(vx) > ARREMESSO ? vx > 0 : posicao > 0.5) ? abrir() : fechar();
    // Onde o dedo tocou. O PanResponder zera `dx` ao assumir o gesto, então medir por ele perderia
    // o trecho já arrastado — e o painel ficaria atrás do dedo.
    let inicio = 0;
    const posicao = (x: number, de: 0 | 1) => Math.min(1, Math.max(0, de + (x - inicio) / largura));
    return [
      PanResponder.create({
        // Na captura: o arrasto da borda vence a lista de baixo, e o toque comum passa direto.
        onMoveShouldSetPanResponderCapture: (e, g) => {
          inicio = e.nativeEvent.pageX - g.dx;
          return inicio <= BORDA && g.dx > FOLGA && horizontal(g.dx, g.dy);
        },
        onPanResponderGrant: () => {
          Keyboard.dismiss();
          setVisivel(true);
        },
        onPanResponderMove: (_, g) => progresso.set(posicao(g.moveX, 0)),
        onPanResponderRelease: (_, g) => soltar(g.vx, posicao(g.moveX, 0)),
        onPanResponderTerminate: fechar,
      }),
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (e, g) => {
          inicio = e.nativeEvent.pageX - g.dx;
          return g.dx < -FOLGA && horizontal(g.dx, g.dy);
        },
        onPanResponderMove: (_, g) => progresso.set(posicao(g.moveX, 1)),
        onPanResponderRelease: (_, g) => soltar(g.vx, posicao(g.moveX, 1)),
        onPanResponderTerminate: abrir,
      }),
    ];
  }, [abrir, fechar, largura, progresso]);

  const estiloVeu = useAnimatedStyle(() => ({ opacity: progresso.get() }));
  const estiloPainel = useAnimatedStyle(() => ({
    transform: [{ translateX: (progresso.get() - 1) * largura }],
  }));

  return (
    <Contexto.Provider value={abrir}>
      <View style={{ flex: 1, backgroundColor: tema.fundo }}>
        <View
          style={{ flex: 1 }}
          importantForAccessibility={visivel ? 'no-hide-descendants' : 'auto'}
          accessibilityElementsHidden={visivel}
          {...gestoAbrir.panHandlers}
        >
          {children}
        </View>
        {visivel ? (
          <View
            style={StyleSheet.absoluteFill}
            accessibilityViewIsModal
            {...gestoFechar.panHandlers}
          >
            <Animated.View style={[StyleSheet.absoluteFill, estiloVeu]}>
              <Pressable
                onPress={fechar}
                accessibilityRole="button"
                accessibilityLabel="Fechar menu"
                style={{ flex: 1, backgroundColor: tema.veu }}
              />
            </Animated.View>
            <Animated.View
              style={[
                estilos.painel,
                { width: largura, backgroundColor: tema.folha, borderRightColor: tema.ouroClaro },
                estiloPainel,
              ]}
            >
              <Conteudo fechar={fechar} />
            </Animated.View>
          </View>
        ) : null}
      </View>
    </Contexto.Provider>
  );
}

/** Botão dos cabeçalhos das abas. */
export function BotaoMenu() {
  const tema = useTema();
  const abrir = useContext(Contexto);
  return (
    <Pressable
      onPress={abrir}
      accessibilityRole="button"
      accessibilityLabel="Abrir menu"
      hitSlop={10}
      style={({ pressed }) => [estilos.botao, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Menu cor={tema.ouroEscuro} />
    </Pressable>
  );
}

function Conteudo({ fechar }: { fechar: () => void }) {
  const tema = useTema();
  const router = useRouter();
  const { top, bottom } = useSafeAreaInsets();
  const atual = useSecaoAtual();
  const hoje = useHoje();
  const { data: contas } = useLiveQuery(db.select().from(perfil).limit(1));
  const conta = contas[0];
  const rotina = useRotina(hoje);
  const { abertos } = useAfazeres();
  const semestre = useGrade().semestres.find((s) => s.active);

  const irParaSecao = (para: Secao) => {
    fechar();
    if (para !== atual) router.navigate(para);
  };
  // Telas fora das abas: o cabeçalho delas diz para onde o voltar leva.
  const abrirTela = (pathname: '/semestre' | '/lixeira' | '/configuracoes') => {
    fechar();
    router.push({ pathname, params: { origem: SECOES[atual] } } as Href);
  };
  const secao = (para: Secao, Icone: Icone, contador?: string) => (
    <Linha
      key={para}
      rotulo={SECOES[para]}
      Icone={Icone}
      ativa={atual === para}
      contador={contador}
      aoTocar={() => irParaSecao(para)}
    />
  );

  return (
    <>
      <View
        style={[
          estilos.cabecalho,
          { paddingTop: top + 18, backgroundColor: tema.cabecalho, borderBottomColor: tema.borda },
        ]}
      >
        {conta ? (
          <>
            {conta.avatarKind === 'uploaded' && conta.avatarLocal ? (
              <Image
                source={{ uri: conta.avatarLocal }}
                style={[estilos.avatar, { borderColor: tema.ouroClaro }]}
              />
            ) : (
              <View
                style={[
                  estilos.avatar,
                  { backgroundColor: conta.accentColor, borderColor: tema.ouroClaro },
                ]}
              >
                <Texto cinzel style={{ color: tema.sobreOuro, fontSize: 15, fontWeight: '600' }}>
                  {iniciais(conta.displayName)}
                </Texto>
              </View>
            )}
            <Texto
              cinzel
              numberOfLines={2}
              style={{ fontSize: 16, fontWeight: '600', flexShrink: 1 }}
            >
              {conta.displayName}
            </Texto>
          </>
        ) : (
          <Texto cinzel style={{ fontSize: 17, letterSpacing: 1.4, fontWeight: '700' }}>
            COMPASSO
          </Texto>
        )}
      </View>
      <ScrollView contentContainerStyle={{ paddingVertical: 10, paddingBottom: bottom + 16 }}>
        {secao('/', IconeHoje)}
        {secao('/calendario', IconeCalendario)}
        {secao('/rotina', IconeRotina, rotina.total ? `${rotina.feitos}/${rotina.total}` : '')}
        {secao('/afazeres', IconeAfazeres, abertos.length ? String(abertos.length) : '')}
        {secao('/recompensas', IconeRecompensas)}
        {secao('/perfil', IconePerfil)}
        <View style={[estilos.fio, { backgroundColor: tema.linha }]} />
        <Linha
          rotulo={nomeDoPeriodo(semestre?.kind)}
          Icone={IconeGrade}
          contador={semestre?.label}
          aoTocar={() => abrirTela('/semestre')}
        />
        <Linha rotulo="Lixeira" Icone={IconeLixeira} aoTocar={() => abrirTela('/lixeira')} />
        <Linha
          rotulo="Configurações"
          Icone={IconeConfiguracoes}
          aoTocar={() => abrirTela('/configuracoes')}
        />
      </ScrollView>
    </>
  );
}

type Icone = ComponentType<{ color: ColorValue; size: number; focused: boolean }>;

function Linha({
  rotulo,
  Icone,
  ativa = false,
  contador,
  aoTocar,
}: {
  rotulo: string;
  Icone: Icone;
  ativa?: boolean;
  contador?: string;
  aoTocar: () => void;
}) {
  const tema = useTema();
  return (
    <Pressable
      onPress={aoTocar}
      accessibilityRole="button"
      accessibilityState={{ selected: ativa }}
      accessibilityLabel={contador ? `${rotulo}, ${contador.replace('/', ' de ')}` : rotulo}
      style={({ pressed }) => [
        estilos.linha,
        (ativa || pressed) && { backgroundColor: tema.painel },
      ]}
    >
      <Icone color={ativa ? tema.ouro : tema.rotulo} size={21} focused={ativa} />
      <Texto
        style={{
          flex: 1,
          fontSize: 15,
          color: ativa ? tema.ouroEscuro : tema.texto,
          fontWeight: ativa ? '700' : '400',
        }}
      >
        {rotulo}
      </Texto>
      {contador ? (
        <Texto cinzel style={{ fontSize: 12, color: tema.rotulo }}>
          {contador}
        </Texto>
      ) : null}
    </Pressable>
  );
}

const estilos = StyleSheet.create({
  painel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRightWidth: 1,
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 16,
  },
  cabecalho: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    minHeight: 48,
    marginHorizontal: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  fio: { height: 1, marginHorizontal: 20, marginVertical: 10 },
  botao: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
});
