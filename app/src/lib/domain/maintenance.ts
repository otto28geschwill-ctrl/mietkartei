import { stateLabels } from '../labels';
import type { EquipmentKind } from '../server/db/schema';
import { taskTemplates } from '../task-templates';
import type { GermanState } from '../working-days';

export const equipmentLabels: Record<EquipmentKind, string> = {
	smoke_alarm: 'Rauchwarnmelder',
	heating: 'Heizung',
	lift: 'Aufzug',
	hot_water: 'Trinkwasseranlage',
	backflow: 'Rückstausicherung',
	extinguisher: 'Feuerlöscher',
	other: 'Sonstiges'
};

const templateKeys: Partial<Record<EquipmentKind, string>> = {
	smoke_alarm: 'rauchwarnmelder',
	heating: 'heizungswartung',
	hot_water: 'legionellen',
	backflow: 'rueckstau',
	extinguisher: 'feuerloescher'
};

export function maintenanceTemplate(kind: EquipmentKind) {
	return taskTemplates.find((entry) => entry.key === templateKeys[kind]);
}

/** An order may precede installation, but its due date and the visit itself may not. */
export function beforeInstallation(installedOn: string | null, ...dates: (string | null)[]) {
	return installedOn !== null && dates.some((date) => date !== null && date < installedOn);
}

// Where to check the scope of the smoke alarm duty. These are prompts for the landlord.
// A building code does not establish a uniform statutory inspection date.
const sleeping = 'Prüfe Schlafräume, Kinderzimmer und Flure, die als Rettungswege dienen.';
const living =
	'Prüfe auch Aufenthaltsräume wie das Wohnzimmer sowie die Flure der Rettungswege. Küchen sind ausgenommen.';
const sleepingUse =
	'Prüfe Räume, in denen bestimmungsgemäß geschlafen wird, und die zugehörigen Rettungswege.';
const smokeAlarmChecks: Record<GermanState, [string, string]> = {
	BW: ['§ 15 LBO BW', sleepingUse],
	BY: ['Art. 46 BayBO', sleeping],
	BE: ['§ 48 BauO Bln', living],
	BB: ['§ 48 BbgBO', living],
	HB: ['§ 48 BremLBO', sleeping],
	HH: ['§ 45 HBauO', sleeping],
	HE: ['§ 14 HBO', sleeping],
	MV: ['§ 48 LBauO M-V', sleeping],
	NI: ['§ 44 NBauO', sleeping],
	NW: ['§ 47 BauO NRW', sleeping],
	RP: ['§ 44 LBauO RP', sleeping],
	SL: ['§ 46 LBO SL', sleeping],
	SN: ['§ 47 SächsBO', sleepingUse],
	ST: ['§ 47 BauO LSA', sleeping],
	SH: ['§ 49 LBO SH', sleeping],
	TH: ['§ 48 ThürBO', sleeping]
};

export function inspectionHint(kind: EquipmentKind, state: GermanState | null): string {
	if (kind === 'smoke_alarm') {
		if (!state)
			return 'Ergänze das Bundesland im Objekt, um den Hinweis zu Rauchwarnmeldern zu sehen. Prüfe Zuständigkeit und Intervall vor Ort.';
		const [source, rooms] = smokeAlarmChecks[state];
		const responsibility = ['BY', 'BE', 'BW', 'HB', 'HE', 'MV', 'NI', 'NW', 'SH', 'SN'].includes(
			state
		)
			? 'Kläre, ob die Bewohner die Betriebsbereitschaft sicherstellen oder der Eigentümer das übernommen hat.'
			: 'Prüfe, wer die Betriebsbereitschaft sicherstellen muss.';
		return [
			stateLabels[state] + ' (' + source + ').',
			rooms,
			responsibility,
			'Beachte die Herstellerangaben und DIN 14676-1.'
		].join(' ');
	}
	if (kind === 'lift')
		return 'Übernimm den Prüftermin aus dem Prüfbericht der zugelassenen Überwachungsstelle. Plane Wartung und Zwischenprüfung getrennt.';
	if (kind === 'heating')
		return 'Prüfe die Wartungsvorgaben des Herstellers. Die Termine des Schornsteinfegers stehen im Feuerstättenbescheid.';
	if (kind === 'hot_water')
		return 'Prüfe nach § 31 TrinkwV, ob für diese Anlage eine Untersuchung auf Legionellen erforderlich ist und welches Intervall gilt.';
	return (
		maintenanceTemplate(kind)?.note ??
		'Übernimm die Termine aus dem Wartungsvertrag oder den Herstellerangaben.'
	);
}
