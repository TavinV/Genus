import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { Role } from '@/lib/api/contracts';
import { ApiError } from '@/lib/api/errors';
import { mockRejectedAttemptsApi, resetMockRejectedAttempts } from '@/lib/api/mocks/rejected-attempts';
import { renderWithSession, type ApiOverrides } from '../../../test/render';
import { RejectedAttemptsScreen } from './RejectedAttemptsScreen';

const create = vi.fn(() => 'blob:foto');
const revoke = vi.fn();

function setup(rejectedAttempts: ApiOverrides['rejectedAttempts'] = {}, opts: { role?: Exclude<Role, 'super_admin'>; route?: string } = {}) {
  const list = vi.fn(mockRejectedAttemptsApi.list);
  const photo = vi.fn(mockRejectedAttemptsApi.photo);
  const view = renderWithSession(<RejectedAttemptsScreen />, {
    role: opts.role ?? 'rh',
    route: opts.route ?? '/rh/tentativas',
    api: { rejectedAttempts: { list, photo, ...rejectedAttempts } },
  });
  return { ...view, list, photo };
}

beforeEach(() => {
  resetMockRejectedAttempts();
  create.mockClear();
  revoke.mockClear();
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
});

describe('Tentativas reprovadas', () => {
  it('lista as pendentes sem pedir nenhuma foto e passa no axe', async () => {
    const { container, photo, list } = setup();
    expect(await screen.findByText(/Reprovação não prova fraude/)).toBeInTheDocument();
    expect(await screen.findAllByRole('button', { name: /Ver a foto/ })).toHaveLength(2);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(photo).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: ['pendente'], establishmentId: '1' }), expect.anything());
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a aba Analisadas pede os dois pareceres', async () => {
    const { list } = setup({}, { route: '/rh/tentativas?aba=analisadas' });
    expect(await screen.findByText('Fraude confirmada')).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: ['fraude_confirmada', 'alarme_falso'] }), expect.anything());
  });

  it('a foto só é pedida ao abrir o detalhe, uma vez', async () => {
    const { photo } = setup({}, { route: '/rh/tentativas?id=1' });
    const img = await screen.findByRole('img', { name: 'Foto capturada pelo totem nesta tentativa' });
    expect(img).toHaveAttribute('src', 'blob:foto');
    expect(photo).toHaveBeenCalledTimes(1);
  });

  it('foto apagada mostra o motivo e não pede o arquivo', async () => {
    const { photo } = setup({}, { route: '/rh/tentativas?id=3' });
    expect(await screen.findByText(/apagada pelo prazo de guarda/)).toBeInTheDocument();
    expect(photo).not.toHaveBeenCalled();
  });

  it('erro ao abrir a foto mostra a mensagem da api', async () => {
    const failing = vi.fn(async () => { throw new ApiError('server', 503, 'MASTER_KEY_AUSENTE', 'Chave mestra não configurada'); });
    setup({ photo: failing }, { route: '/rh/tentativas?id=1' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Chave mestra não configurada');
  });

  it('o parecer passa por confirmação e envia a observação', async () => {
    const dismiss = vi.fn(mockRejectedAttemptsApi.dismiss);
    setup({ dismiss }, { route: '/rh/tentativas?id=1' });
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: 'Observação (opcional)' }), 'Pouca luz');
    await user.click(screen.getByRole('button', { name: 'Alarme falso' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('não pode ser desfeito');
    expect(dismiss).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Alarme falso' }));
    await waitFor(() => expect(dismiss).toHaveBeenCalledWith('1', 'Pouca luz'));
    expect(await screen.findByText(/Por Lúcia Martins/)).toBeInTheDocument();
  });

  it('gestor não vê a tela nem consulta a api', async () => {
    const { list } = setup({}, { role: 'gestor' });
    expect(await screen.findByText('Sem permissão para esta tela')).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });
});
