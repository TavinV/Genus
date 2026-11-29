import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { mockDevicesApi, resetMockDevices } from '@/lib/api/mocks/devices';
import { renderWithSession, type ApiOverrides } from '../../../test/render';
import { LivenessThresholdCard, parseThreshold } from './LivenessThresholdCard';

function setup(devices: ApiOverrides['devices'] = {}, props: { sessionOpen?: boolean; deviceId?: string } = {}) {
  const setLivenessThreshold = vi.fn(mockDevicesApi.setLivenessThreshold);
  const applyLivenessSuggestion = vi.fn(mockDevicesApi.applyLivenessSuggestion);
  const view = renderWithSession(<LivenessThresholdCard deviceId={props.deviceId ?? '1'} current={0.85} sessionOpen={props.sessionOpen ?? false} />, {
    api: { devices: { setLivenessThreshold, applyLivenessSuggestion, ...devices } },
  });
  return { ...view, setLivenessThreshold, applyLivenessSuggestion };
}

beforeEach(() => resetMockDevices());

describe('parseThreshold', () => {
  it.each([
    ['0,82', 0.82],
    ['0.5', 0.5],
    [' 0,95 ', 0.95],
    ['0,49', null],
    ['0,96', null],
    ['0,825', null],
    ['abc', null],
    ['', null],
  ])('%j → %j', (text, expected) => expect(parseThreshold(text)).toBe(expected));
});

describe('Limiar de vivacidade', () => {
  it('aplicar a sugestão avisa sobre fraudes não vistas e só grava depois de confirmar', async () => {
    const { applyLivenessSuggestion } = setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Aplicar sugestão' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('de 0,85 para 0,80');
    expect(dialog).toHaveTextContent('pode liberar fraudes que nunca foram vistas');
    expect(applyLivenessSuggestion).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Aplicar sugestão' }));
    await waitFor(() => expect(applyLivenessSuggestion).toHaveBeenCalledWith('1', 0.8));
  });

  it('sugestão desatualizada mostra o motivo no diálogo', async () => {
    const apply = vi.fn(async () => { throw new ApiError('conflict', 409, 'SUGESTAO_DESATUALIZADA', 'A sugestão mudou.'); });
    setup({ applyLivenessSuggestion: apply });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Aplicar sugestão' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Aplicar sugestão' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A sugestão mudou.');
  });

  it('ajuste manual abre a modal recomendando calibrar com pessoas, e permite seguir', async () => {
    const { setLivenessThreshold } = setup();
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Ajustar manualmente' });
    expect(button).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Novo limiar' }), '0,78');
    await user.click(button);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('O ideal é calibrar o totem com pessoas e evitar ajustes manuais');
    expect(dialog).toHaveTextContent('de 0,85 para 0,78');
    expect(setLivenessThreshold).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Ajustar mesmo assim' }));
    await waitFor(() => expect(setLivenessThreshold).toHaveBeenCalledWith('1', 0.78));
  });

  it('cancelar a modal não grava', async () => {
    const { setLivenessThreshold } = setup();
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: 'Novo limiar' }), '0,9');
    await user.click(screen.getByRole('button', { name: 'Ajustar manualmente' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }));
    expect(setLivenessThreshold).not.toHaveBeenCalled();
  });

  it('valor fora da faixa mostra erro', async () => {
    setup();
    await userEvent.type(screen.getByRole('textbox', { name: 'Novo limiar' }), '0,3');
    expect(screen.getByText(/Use um valor de 0,50 a 0,95/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajustar manualmente' })).toBeDisabled();
  });

  it('com calibração em andamento, nada pode ser mudado', async () => {
    setup({}, { sessionOpen: true });
    expect(await screen.findByRole('button', { name: 'Aplicar sugestão' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Novo limiar' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('calibração em andamento');
  });

  it('sem sugestão, explica o motivo', async () => {
    setup({}, { deviceId: '2' });
    expect(await screen.findByText(/Ainda não há sugestão/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aplicar sugestão' })).not.toBeInTheDocument();
  });
});
