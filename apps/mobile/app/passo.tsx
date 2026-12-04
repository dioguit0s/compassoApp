import {
  alternarDiaDaSemana,
  DIAS_UTEIS,
  rotuloDosDias,
  TODOS_OS_DIAS,
  valeNoDiaDaSemana,
} from '@compasso/core';
import { ErroDeValidacao } from '@compasso/core/local';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { pedirPermissao } from '../src/notificacoes';
import { repositorio } from '../src/sync';
import { useTema } from '../src/tema';
import { CabecalhoModal, Folha } from '../src/ui/Cabecalho';
import { CampoHora } from '../src/ui/CampoDataHora';
import { Botao, Campo, Chip, Rotulo } from '../src/ui/Campos';
import { useAlerta } from '../src/ui/Dialogo';
import { Texto } from '../src/ui/Texto';

const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** Criar/editar um passo da rotina (ADR-0019): nome, dias da semana, horário e aviso opcionais. */
export default function Passo() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const tema = useTema();
  const router = useRouter();
  const alerta = useAlerta();
  const [atual] = useState(() => (id ? repositorio.obterPasso(id) : undefined));
  const [nome, setNome] = useState(atual?.title ?? '');
  const [dias, setDias] = useState(atual?.weekdays ?? TODOS_OS_DIAS);
  const [comHora, setComHora] = useState(!!atual?.time);
  const [hora, setHora] = useState(atual?.time ?? '07:00');
  const [avisar, setAvisar] = useState(atual?.notify ?? false);
  const [erro, setErro] = useState('');

  const salvar = () => {
    const dados = {
      title: nome,
      weekdays: dias,
      time: comHora ? hora : null,
      notify: comHora && avisar,
    };
    try {
      if (atual) repositorio.editarPasso(atual.id, dados);
      else repositorio.criarPasso(dados);
      router.back();
    } catch (e) {
      setErro(e instanceof ErroDeValidacao ? e.motivos.join('; ') : (e as Error).message);
    }
  };
  const excluir = () =>
    alerta('Excluir este passo?', 'Ele sai da rotina de todos os dias.', [
      {
        text: 'Excluir',
        style: 'destructive',
        onPress: () => {
          repositorio.excluirPasso(atual!.id);
          router.back();
        },
      },
      { text: 'Cancelar', style: 'cancel' },
    ]);

  return (
    <Folha>
      <ScrollView contentContainerStyle={estilos.corpo} keyboardShouldPersistTaps="handled">
        <CabecalhoModal
          emFolha
          titulo={atual ? 'Passo' : 'Novo passo'}
          rotuloSalvar={atual ? 'Salvar' : 'Criar'}
          aoSalvar={salvar}
        />
        <Campo
          rotulo="Nome"
          value={nome}
          onChangeText={setNome}
          placeholder="Beber água"
          maxLength={200}
          autoFocus={!atual}
          style={{ fontSize: 15 }}
        />
        <View style={estilos.grupo}>
          <View style={estilos.linha}>
            <Rotulo>Dias</Rotulo>
            <Texto style={{ fontSize: 12, color: tema.sutil }}>{rotuloDosDias(dias)}</Texto>
          </View>
          <View style={estilos.dias}>
            {DIAS.map((nomeDoDia, i) => {
              const ativo = valeNoDiaDaSemana(dias, i);
              return (
                <Pressable
                  key={nomeDoDia}
                  onPress={() => setDias((d) => alternarDiaDaSemana(d, i))}
                  accessibilityRole="checkbox"
                  accessibilityLabel={nomeDoDia}
                  accessibilityState={{ checked: ativo }}
                  style={[
                    estilos.dia,
                    ativo
                      ? { backgroundColor: tema.ouro, borderColor: tema.ouroEscuro }
                      : { backgroundColor: tema.campo, borderColor: tema.bordaCampo },
                  ]}
                >
                  <Texto style={{ fontSize: 12, color: ativo ? tema.sobreOuro : tema.sutil }}>
                    {nomeDoDia}
                  </Texto>
                </Pressable>
              );
            })}
          </View>
          <View style={estilos.chips}>
            <Chip
              rotulo="Todos os dias"
              ativo={dias === TODOS_OS_DIAS}
              aoTocar={() => setDias(TODOS_OS_DIAS)}
            />
            <Chip
              rotulo="Dias úteis"
              ativo={dias === DIAS_UTEIS}
              aoTocar={() => setDias(DIAS_UTEIS)}
            />
          </View>
        </View>
        <View style={estilos.grupo}>
          <Rotulo>Horário</Rotulo>
          <View style={estilos.chips}>
            <Chip rotulo="Qualquer hora" ativo={!comHora} aoTocar={() => setComHora(false)} />
            <Chip rotulo="Com horário" ativo={comHora} aoTocar={() => setComHora(true)} />
          </View>
          {comHora ? (
            <View style={estilos.hora}>
              <View style={{ width: 96 }}>
                <CampoHora rotulo="Começa" valor={hora} aoMudar={setHora} />
              </View>
              <Chip
                rotulo="Avisar no horário"
                ativo={avisar}
                aoTocar={() => {
                  // Permissão pedida aqui, que é quando a pessoa quis um aviso.
                  if (!avisar) void pedirPermissao();
                  setAvisar(!avisar);
                }}
              />
            </View>
          ) : null}
        </View>
        {erro ? <Texto style={{ color: tema.perigo, fontSize: 12.5 }}>{erro}</Texto> : null}
        {atual ? <Botao perigo rotulo="Excluir passo" aoTocar={excluir} /> : null}
      </ScrollView>
    </Folha>
  );
}

const estilos = StyleSheet.create({
  corpo: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 30, gap: 18 },
  grupo: { gap: 10 },
  linha: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  dias: { flexDirection: 'row', gap: 5 },
  dia: {
    flex: 1,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 7,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  hora: { flexDirection: 'row', alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' },
});
