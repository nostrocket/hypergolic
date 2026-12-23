import unittest

from launch_journey import (CheckFailed, Journey, app_text, dialog_button, find, napplet_button, napplet_field,
                            napplet_text, require_disposable_offline, selected_npub, signed_outcome, summary)

NPUB = 'npub1' + 'q' * 58


def node(name='', text='', bounds='[0,0][10,10]', depth=0, **values):
    return {'resource-id': name, 'text': text, 'bounds': bounds, '_webview-depth': depth, **values}


class LaunchJourneyTests(unittest.TestCase):
    def test_a_napplet_cannot_stand_in_for_an_app_control(self):
        nodes = [node('approval-sheet-approve', depth=1)]
        self.assertIsNone(find(nodes, 'approval-sheet-approve'))

    def test_an_app_control_cannot_stand_in_for_a_napplet_control(self):
        button = {'class': 'android.widget.Button'}
        self.assertIsNone(napplet_button('Write')([node(text='Write', **button)]))
        self.assertIsNotNone(napplet_button('Write')([node(text='Write', depth=1, **button)]))

    def test_typed_text_is_not_its_own_echo(self):
        field = node(text='marker', depth=2, **{'class': 'android.widget.EditText'})
        echo = node(text='marker', depth=2, **{'class': 'android.widget.TextView'})
        self.assertIsNone(napplet_text(lambda text: text == 'marker')([field]))
        self.assertIs(napplet_text(lambda text: text == 'marker')([field, echo]), echo)

    def test_the_key_field_is_not_the_value_field(self):
        key, value = (node(text=text, depth=2, **{'class': 'android.widget.EditText'}) for text in ('sample', ''))
        self.assertIs(napplet_field('sample')([key, value]), value)

    def test_reveal_turns_back_at_the_end_of_the_page(self):
        page = node(depth=0, bounds='[0,0][100,1000]', **{'class': 'android.webkit.WebView'})
        wanted = node(text='Write', depth=1, enabled='true', **{'class': 'android.widget.Button'})
        swipes = []

        class Driver:
            args = type('Args', (), {'timeout': 20, 'package': 'app'})

            def nodes(self):
                turned = any(start < end for start, end in swipes)
                return b'', [page, wanted] if turned else [page]

            def adb_run(self, *arguments):
                swipes.append((int(arguments[4]), int(arguments[6])))

        self.assertIs(Journey(Driver()).reveal(napplet_button('Write'), 'Write', 'WebView'), wanted)
        self.assertGreater(swipes[0][0], swipes[0][1])

    def test_hidden_and_duplicate_controls(self):
        self.assertIsNone(find([node('send', bounds='[0,0][0,0]')], 'send'))
        with self.assertRaises(CheckFailed):
            find([node('send'), node('send')], 'send')

    def test_identity_must_be_complete(self):
        self.assertEqual(selected_npub([node('shell-settings', 'Settings for ' + NPUB)]), NPUB)
        self.assertIsNone(selected_npub([node('shell-settings', 'Settings')]))

    def test_only_a_completed_signature_counts_as_signed(self):
        self.assertIsNone(signed_outcome([]))
        self.assertTrue(signed_outcome([node('approval-outcome', 'No relay accepted the event. Dismiss status')]))
        with self.assertRaises(CheckFailed):
            signed_outcome([node('approval-outcome', 'Approval was not completed. Dismiss status')])

    def test_native_button_text_ignores_capitals(self):
        button = node(text='APPROVE ONCE', enabled='true', **{'class': 'android.widget.Button'})
        self.assertIs(dialog_button([button], 'Approve once'), button)
        self.assertIsNone(dialog_button([button], 'Reject'))

    def test_a_disabled_or_napplet_button_cannot_approve(self):
        button = {'text': 'Approve once', 'class': 'android.widget.Button'}
        self.assertIsNone(dialog_button([node(enabled='false', **button)], 'Approve once'))
        self.assertIsNone(dialog_button([node(enabled='true', depth=1, **button)], 'Approve once'))

    def test_napplet_text_cannot_stand_in_for_the_review(self):
        self.assertIsNone(app_text(lambda text: text == 'Publish a note')([node(text='Publish a note', depth=1)]))

    def test_the_journey_refuses_to_start_while_the_internet_is_reachable(self):
        def device(outcomes):
            answers = iter(('1', *outcomes))
            return type('Driver', (), {'adb_run': lambda self, *arguments: next(answers)})()

        require_disposable_offline(device(('1', '1', '1')))
        for outcomes in (('0',), ('1', '0'), ('1', '1', '0'), ('127',), ('',)):
            with self.assertRaises(CheckFailed):
                require_disposable_offline(device(outcomes))

    def test_failure_summary_names_what_was_visible(self):
        nodes = [node('ready', 'Starting…', depth=1, **{'class': 'android.widget.TextView'}),
                 node('hidden', 'Hidden', bounds='[0,0][0,0]')]
        self.assertEqual(summary(nodes), ["web TextView #ready 'Starting…'"])


if __name__ == '__main__':
    unittest.main()
