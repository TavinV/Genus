import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { Role } from '@/lib/api/contracts';
import { toApiError } from '@/lib/api/errors';
import { MOCK_SESSION_KEY } from '@/lib/api/mocks';
import { resetMockEmployees } from '@/lib/api/mocks/employees';
import { mockSchedulesApi, resetMockSchedules } from '@/lib/api/mocks/schedules';
import { renderWithSession } from '../../../test/render';
import { SchedulesScreen } from './SchedulesScreen';

type R = Exclude<Role, 'super_admin'>;
const asSession = (role: R) => window.sessionStorage.setItem(MOCK_SESSION_KEY, JSON.stringify({ role, pending2fa: false }));

function setup(role: R = 'rh', overrides: Partial<typeof mockSchedulesApi> = {}, route = '/rh/escalas') {
  asSession(role);
  const spies = {
    list: vi.fn(overrides.list ?? mockSchedulesApi.list),
    get: vi.fn(overrides.get ?? mockSchedulesApi.get),
    create: vi.fn(overrides.create ?? mockSchedulesApi.create),
    update: vi.fn(overrides.update ?? mockSchedulesApi.update),
    employeeSchedules: vi.fn(overrides.employeeSchedules ?? mockSchedulesApi.employeeSchedules),
    assign: vi.fn(overrides.assign ?? mockSchedulesApi.assign),
  };
  return { ...renderWithSession(<SchedulesScreen />, { role, route, api: { schedules: spies } }), ...spies };
}

const fill = (dialog: HTMLElement, label: string, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const openNew = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Nova escala' }));
  return screen.findByRole('dialog', { name: 'Nova escala' });
};

beforeEach(() => {
  resetMockSchedules();
  resetMockEmployees();
});

describe('Escalas: lista e detalhe', () => {
  it('lista as escalas do estabelecimento com tipo, ciclo e carga', async () => {
    const { list } = setup();
    expect(await screen.findByText('Campo 6x1 · 44 h')).toBeInTheDocument();
    expect(screen.getByText('Ordenha 12x36')).toBeInTheDocument();
    expect(screen.getByText('Cíclica · 2 dias')).toBeInTheDocument();
    expect(screen.getAllByText('44:00').length).toBeGreaterThan(0);
    expect(list).toHaveBeenCalledWith({ establishmentId: '1' }, expect.anything());
  });

  it('vazio, erro com retry e 403/404', async () => {
    const { unmount } = setup('rh', { list: async () => [] });
    expect(await screen.findByText('Nenhuma escala')).toBeInTheDocument();
    unmount();
    const list = vi.fn().mockRejectedValueOnce(toApiError(500, {})).mockImplementation(mockSchedulesApi.list);
    const second = setup('rh', { list });
    await userEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Campo 6x1 · 44 h')).toBeInTheDocument();
    second.unmount();
    for (const status of [403, 404]) {
      const v = setup('rh', { list: async () => { throw toApiError(status, {}); } });
      expect(await screen.findByText('Item não encontrado')).toBeInTheDocument();
      v.unmount();
    }
  });

  it('avisos aparecem no detalhe com o texto da api e nunca bloqueiam', async () => {
    setup();
    await userEvent.click(await screen.findByText('Campo 6x1 · 44 h'));
    const panel = await screen.findByRole('dialog', { name: 'Campo 6x1 · 44 h' });
    expect(within(panel).getByText(/Carga semanal acima do limite\./)).toBeInTheDocument();
    expect(within(panel).getByText(/42:00/)).toBeInTheDocument();
    expect(within(panel).getByText(/16\/12\/2026/)).toBeInTheDocument();
    expect(within(panel).getAllByText(/nunca impedem salvar/).length).toBeGreaterThan(0);
    expect(within(panel).getByText('Folga')).toBeInTheDocument();
  });

  it('?aviso= pré-filtra as escalas com aquele aviso', async () => {
    setup('rh', {}, '/rh/escalas?aviso=folgas_abaixo_minimo');
    expect(await screen.findByText('Plantão livre')).toBeInTheDocument();
    expect(screen.queryByText('Campo 6x1 · 44 h')).toBeNull();
    expect(screen.queryByText('Ordenha 12x36')).toBeNull();
  });

  it('?aviso=carga_semanal_acima_limite mostra as duas escalas acima do limite', async () => {
    setup('rh', {}, '/rh/escalas?aviso=carga_semanal_acima_limite');
    expect(await screen.findByText('Campo 6x1 · 44 h')).toBeInTheDocument();
    expect(screen.getByText('Administrativo 5x2 · 44 h')).toBeInTheDocument();
    expect(screen.queryByText('Plantão livre')).toBeNull();
  });

  it('permissão: rh e admin editam; gestor vê 403 da tela', async () => {
    const rh = setup('rh');
    expect(await screen.findByRole('button', { name: 'Nova escala' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Atribuir escala' })).toBeInTheDocument();
    rh.unmount();
    const admin = setup('admin');
    await screen.findByText('Campo 6x1 · 44 h');
    expect(screen.getByRole('button', { name: 'Nova escala' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Atribuir escala' })).toBeInTheDocument();
    admin.unmount();
    const gestor = setup('gestor');
    expect(await screen.findByText('Sem permissão para esta tela')).toBeInTheDocument();
    expect(gestor.list).not.toHaveBeenCalled();
  });

  it('não tem violações de acessibilidade', async () => {
    const { container } = setup();
    await screen.findByText('Campo 6x1 · 44 h');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Escalas: criar, editar e atribuir', () => {
  it('cria uma escala semanal preenchendo o horário uma vez, mesmo com aviso de carga', async () => {
    const { create } = setup();
    const dialog = await openNew();
    await userEvent.type(within(dialog).getByLabelText(/Nome da escala/), 'Turno longo');
    fill(dialog, 'Entrada padrão', '07:00');
    fill(dialog, 'Saída padrão', '17:00');
    // 5x2 já vem com sábado e domingo de folga, e a carga vem somada.
    expect(within(dialog).getByRole('button', { name: 'Sábado' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(dialog).getByRole('button', { name: 'Segunda' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(within(dialog).getByLabelText(/Carga semanal/)).toHaveValue('50:00'));
    const save = within(dialog).getByRole('button', { name: 'Salvar' });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ establishmentId: '1', name: 'Turno longo', type: '5x2', cycleType: 'semanal', weeklyMinutes: 3000 });
    const days = create.mock.calls[0]?.[0].days ?? [];
    expect(days).toHaveLength(7);
    expect(days.filter((d) => d.isDayOff).map((d) => d.position)).toEqual([0, 6]);
    expect(days[3]).toMatchObject({ startTime: '07:00', endTime: '17:00', breakStartTime: null, breakEndTime: null, crossesMidnight: false });
    // Salvou apesar do aviso de carga, e a lista já mostra a escala nova.
    expect(await screen.findByText('Turno longo')).toBeInTheDocument();
    const list = await mockSchedulesApi.list({ establishmentId: '1' });
    expect(list.some((s) => s.name === 'Turno longo')).toBe(true);
  });

  it('um dia diferente guarda o próprio horário, e pode voltar ao padrão ou valer para todos', async () => {
    setup();
    const dialog = await openNew();
    fill(dialog, 'Entrada padrão', '08:00');
    fill(dialog, 'Saída padrão', '17:00');
    const friday = within(dialog).getByRole('listitem', { name: 'Sexta' });
    const monday = within(dialog).getByRole('listitem', { name: 'Segunda' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mudar horário de Sexta' }));
    fill(dialog, 'Saída de Sexta', '16:00');
    fill(dialog, 'Saída padrão', '18:00');
    expect(within(dialog).getByLabelText('Saída de Sexta')).toHaveValue('16:00');
    expect(monday).toHaveTextContent('08:00 às 18:00');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Voltar ao padrão em Sexta' }));
    expect(friday).toHaveTextContent('08:00 às 18:00');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Mudar horário de Sexta' }));
    fill(dialog, 'Saída de Sexta', '15:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Usar em todos os dias o horário de Sexta' }));
    expect(within(dialog).getByLabelText('Saída padrão')).toHaveValue('15:00');
    expect(monday).toHaveTextContent('08:00 às 15:00');
  });

  it('a carga escrita à mão não é sobrescrita, e a soma pode ser retomada', async () => {
    setup();
    const dialog = await openNew();
    const weekly = within(dialog).getByLabelText(/Carga semanal/);
    await userEvent.type(weekly, '44:00');
    fill(dialog, 'Entrada padrão', '08:00');
    fill(dialog, 'Saída padrão', '17:00');
    expect(weekly).toHaveValue('44:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Usar a soma dos horários: 45:00' }));
    expect(weekly).toHaveValue('45:00');
  });

  it('o tipo 12x36 monta o ciclo de 2 dias, um de trabalho e um de folga', async () => {
    setup();
    const dialog = await openNew();
    await userEvent.click(within(dialog).getByRole('combobox', { name: /^Tipo/ }));
    await userEvent.click(await screen.findByRole('option', { name: /12 h de trabalho/ }));
    expect(within(dialog).getByLabelText(/Dias do ciclo/)).toHaveValue('2');
    expect(within(dialog).getByRole('button', { name: 'Dia 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByRole('button', { name: 'Dia 2' })).toHaveAttribute('aria-pressed', 'false');
    fill(dialog, 'Entrada padrão', '19:00');
    fill(dialog, 'Saída padrão', '07:00');
    expect(within(dialog).getByText(/\(vira a meia-noite\)/)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByLabelText(/Carga semanal/)).toHaveValue('42:00'));
  });

  it('salvar sem horário explica o que falta', async () => {
    const { create } = setup();
    const dialog = await openNew();
    await userEvent.type(within(dialog).getByLabelText(/Nome da escala/), 'Sem horário');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    expect(await within(dialog).findByText(/Horário padrão: informe entrada e saída/)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('duplica uma escala para mudar só o intervalo do outro grupo', async () => {
    const { create, update } = setup();
    await userEvent.click(await screen.findByText('Campo 6x1 · 44 h'));
    await userEvent.click(await screen.findByRole('button', { name: 'Duplicar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Duplicar escala' });
    expect(within(dialog).getByLabelText(/Nome da escala/)).toHaveValue('Campo 6x1 · 44 h (cópia)');
    expect(within(dialog).getByLabelText('Início do intervalo padrão')).toHaveValue('11:00');
    fill(dialog, 'Início do intervalo padrão', '12:00');
    fill(dialog, 'Fim do intervalo padrão', '13:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(update).not.toHaveBeenCalled();
    const body = create.mock.calls[0]?.[0];
    // A carga salva na origem (44:00) não é a soma dos horários: continua como estava.
    expect(body).toMatchObject({ establishmentId: '1', type: '6x1', cycleType: 'semanal', weeklyMinutes: 2640 });
    expect(body?.days.filter((d) => !d.isDayOff)).toHaveLength(6);
    expect(body?.days.every((d) => d.isDayOff || d.breakStartTime === '12:00')).toBe(true);
  });

  it('o formulário preenchido não tem violações de acessibilidade', async () => {
    setup();
    const dialog = await openNew();
    fill(dialog, 'Entrada padrão', '08:00');
    fill(dialog, 'Saída padrão', '17:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mudar horário de Sexta' }));
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('na edição tipo e ciclo são somente leitura e salvar chama update só com nome, carga e dias', async () => {
    const { update } = setup();
    await userEvent.click(await screen.findByText('Ordenha 12x36'));
    await userEvent.click(await screen.findByRole('button', { name: 'Editar escala' }));
    const dialog = await screen.findByRole('dialog', { name: 'Editar escala' });
    expect(within(dialog).getByLabelText('Tipo')).toHaveAttribute('readonly');
    expect(within(dialog).getByLabelText('Ciclo')).toHaveAttribute('readonly');
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    const name = within(dialog).getByLabelText(/Nome da escala/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Ordenha noturna');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('3', expect.objectContaining({ name: 'Ordenha noturna', weeklyMinutes: 2520 })));
    expect(Object.keys(update.mock.calls[0]?.[1] ?? {}).sort()).toEqual(['days', 'name', 'weeklyMinutes']);
  });

  it('escala com aviso continua salvável (botão Salvar nunca desabilitado por aviso)', async () => {
    setup();
    await userEvent.click(await screen.findByText('Campo 6x1 · 44 h'));
    await userEvent.click(await screen.findByRole('button', { name: 'Editar escala' }));
    const dialog = await screen.findByRole('dialog', { name: 'Editar escala' });
    expect(within(dialog).getByRole('button', { name: 'Salvar' })).toBeEnabled();
  });

  it('atribui a escala a um colaborador com vigência', async () => {
    const { assign } = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Atribuir escala' }));
    const dialog = await screen.findByRole('dialog', { name: 'Atribuir escala' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Colaborador/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Maria Aparecida Souza/ }));
    await userEvent.click(within(dialog).getByRole('combobox', { name: /^Escala/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'Plantão livre' }));
    fireEvent.change(within(dialog).getByLabelText(/Início da vigência/), { target: { value: '2027-01-01' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Atribuir' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('103', { scheduleId: '4', validFrom: '2027-01-01', validTo: null }));
  });
});

describe('mock de schedules', () => {
  it('criar muda o que a próxima leitura devolve e vigência sobreposta dá 409', async () => {
    const created = await mockSchedulesApi.create({
      establishmentId: '1', name: 'Nova', type: 'livre', cycleType: 'semanal', weeklyMinutes: 3000,
      days: [{ position: 0, startTime: '08:00', endTime: '16:00' }],
    });
    expect((await mockSchedulesApi.get(created.id)).warnings.map((w) => w.code)).toContain('carga_semanal_acima_limite');
    await expect(mockSchedulesApi.assign('101', { scheduleId: '2', validFrom: '2024-01-01' })).rejects.toMatchObject({ status: 409, code: 'ESCALA_SOBREPOSTA' });
  });
});
