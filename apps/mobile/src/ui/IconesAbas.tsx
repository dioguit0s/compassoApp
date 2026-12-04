import Svg, { Circle, Path, Rect } from 'react-native-svg';
import type { ColorValue } from 'react-native';

type Props = { color: ColorValue; size: number; focused: boolean };

/**
 * Ícones da barra de abas: ativa é preenchida em ouro, inativa é contorno. Sem `tabBarIcon`, o
 * React Navigation cai num ícone de fonte que o app não empacota e o Android desenha um
 * retângulo vazio (visto no emulador).
 */
const FUNDO = '#EFE3CC';

export function IconeHoje({ color, size, focused }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 2 21 6v9c0 5-5 8-9 9-4-1-9-4-9-9V6Z"
        fill={focused ? color : 'none'}
        stroke={focused ? 'none' : color}
        strokeWidth={1.6}
      />
    </Svg>
  );
}

export function IconeCalendario({ color, size, focused }: Props) {
  if (focused) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Rect x={3} y={5} width={18} height={16} rx={2} fill={color} />
        <Path d="M3 10h18" stroke={FUNDO} strokeWidth={1.6} />
        <Path d="M8 3v4M16 3v4" stroke={color} strokeWidth={1.6} />
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect
        x={3}
        y={5}
        width={18}
        height={16}
        rx={2}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
      />
      <Path d="M3 10h18M8 3v4M16 3v4" stroke={color} strokeWidth={1.6} />
    </Svg>
  );
}

export function IconeRecompensas({ color, size, focused }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle
        cx={12}
        cy={12}
        r={8.6}
        fill={focused ? color : 'none'}
        stroke={focused ? 'none' : color}
        strokeWidth={1.6}
      />
      <Path
        d="M12 6.6l1.7 3.8 4.1.4-3.1 2.8.9 4-3.6-2.1-3.6 2.1.9-4-3.1-2.8 4.1-.4Z"
        fill={focused ? FUNDO : color}
      />
    </Svg>
  );
}

export function IconePerfil({ color, size, focused }: Props) {
  const p = focused ? { fill: color } : { fill: 'none', stroke: color, strokeWidth: 1.6 };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={8} r={3.8} {...p} />
      <Path d="M4.5 20c0-4.2 3.4-6.6 7.5-6.6s7.5 2.4 7.5 6.6" {...p} />
    </Svg>
  );
}

// Os de baixo só aparecem no menu lateral, com o mesmo traço.

/** Rotina: o ciclo do dia. */
export function IconeRotina({ color, size, focused }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle
        cx={12}
        cy={12}
        r={4.2}
        fill={focused ? color : 'none'}
        stroke={color}
        strokeWidth={1.6}
      />
      <Path
        d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"
        stroke={color}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
    </Svg>
  );
}

/** Afazeres: lista com o primeiro feito. */
export function IconeAfazeres({ color, size, focused }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M3 6.4 5 8.4 8.6 4.4M3 16.6l2 2 3.6-4"
        stroke={color}
        strokeWidth={focused ? 2.4 : 1.6}
        fill="none"
      />
      <Path d="M12 6.5h9M12 16.7h9" stroke={color} strokeWidth={focused ? 2.4 : 1.6} />
    </Svg>
  );
}

export function IconeGrade({ color, size }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M12 4 2.5 8.6 12 13.2l9.5-4.6ZM6.2 10.6v5.2c1.5 1.6 3.5 2.4 5.8 2.4s4.3-.8 5.8-2.4v-5.2M21.5 8.6v6"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  );
}

export function IconeLixeira({ color, size }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M4 6.5h16M9 6.5V4h6v2.5M6 6.5 7 20h10l1-13.5M10 10.5v6M14 10.5v6"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  );
}

export function IconeConfiguracoes({ color, size }: Props) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M3 7h9M18 7h3M3 17h3M12 17h9" stroke={color} strokeWidth={1.6} />
      <Circle cx={15} cy={7} r={2.8} fill="none" stroke={color} strokeWidth={1.6} />
      <Circle cx={9} cy={17} r={2.8} fill="none" stroke={color} strokeWidth={1.6} />
    </Svg>
  );
}
