import { proximaHoraCheia } from '@compasso/core';
import { ErroDeValidacao } from '@compasso/core/local';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { pedirPermissao } from '../src/notificacoes';
import { repositorio } from '../src/sync';
import { useTema } from '../src/tema';
import { useAviso } from '../src/ui/Aviso';
import { CabecalhoModal, Folha } from '../src/ui/Cabecalho';
import { CampoDataHora } from '../src/ui/CampoDataHora';
import { Botao, Campo, Chip, Rotulo } from '../src/ui/Campos';
import { Texto } from '../src/ui/Texto';

/** Editar um afazer (ADR-0019): o texto e, se quiser, quando avisar. */
export default function Afazer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tema = useTema();
  const router = useRouter();
  const aviso = useAviso();
  const [atual] = useState(() => repositorio.obterAfazer(id));
  const [titulo, setTitulo] = useState(atual?.title ?? '');
  const [quando, setQuando] = useState<Date | null>(atual?.remindAt ?? null);
  const [erro, setErro] = useState('');

  if (!atual) {
    return (
      <Folha>
        <Texto style={{ padding: 20, paddingBottom: 40, color: tema.sutil }}>
          Este afazer foi excluído.
        </Texto>
      </Folha>
    );
  }
  const salvar = () => {
    try {
      repositorio.editarAfazer(atual.id, { title: titulo, remindAt: quando });
      router.back();
    } catch (e) {
      setErro(e instanceof ErroDeValidacao ? e.motivos.join('; ') : (e as Error).message);
    }
  };
  const excluir = () => {
    repositorio.excluirAfazeres([atual.id]);
    router.back();
    aviso({
      texto: 'Afazer na lixeira',
      acao: { rotulo: 'Desfazer', aoTocar: () => repositorio.restaurarAfazeres([atual.id]) },
    });
  };

  return (
    <Folha>
      <ScrollView contentContainerStyle={estilos.corpo} keyboardShouldPersistTaps="handled">
        <CabecalhoModal emFolha titulo="Afazer" aoSalvar={salvar} />
        <Campo
          rotulo="O que fazer"
          value={titulo}
          onChangeText={setTitulo}
          maxLength={500}
          multiline
          style={{ fontSize: 15 }}
        />
        <View style={estilos.grupo}>
          <Rotulo>Aviso</Rotulo>
          <View style={estilos.chips}>
            <Chip rotulo="Sem aviso" ativo={!quando} aoTocar={() => setQuando(null)} />
            <Chip
              rotulo="Em data e hora"
              ativo={!!quando}
              aoTocar={() => {
                if (quando) return;
                // Permissão pedida aqui, que é quando a pessoa quis um aviso.
                void pedirPermissao();
                setQuando(proximaHoraCheia(new Date()));
              }}
            />
          </View>
          {quando ? <CampoDataHora rotulo="Avisar" valor={quando} aoMudar={setQuando} /> : null}
          {quando && quando.getTime() <= Date.now() ? (
            <Texto style={{ fontSize: 12, color: tema.sutil }}>
              Esse horário já passou: não haverá aviso.
            </Texto>
          ) : null}
        </View>
        {erro ? <Texto style={{ color: tema.perigo, fontSize: 12.5 }}>{erro}</Texto> : null}
        <Botao perigo rotulo="Excluir afazer" aoTocar={excluir} />
      </ScrollView>
    </Folha>
  );
}

const estilos = StyleSheet.create({
  corpo: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 30, gap: 18 },
  grupo: { gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
