import SwiftUI
import UIKit

/// Shared display for one-time secrets and other sensitive values. Features
/// retain ownership of copy, expiry and persistence; this base owns masking,
/// reveal state and accessible layout.
struct MPSensitiveValue: View {
    let value: String
    @Binding var isRevealed: Bool
    let revealLabel: String
    let hideLabel: String
    let accessibilityIdentifier: String

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    static func visibleText(value: String, isRevealed: Bool) -> String {
        isRevealed ? value : "••••••••••••"
    }

    static func accessibilityValue(value: String, isRevealed: Bool) -> String {
        isRevealed ? value : "Đã ẩn"
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    valueText
                    revealButton
                }
            } else {
                HStack(alignment: .center, spacing: 8) {
                    valueText
                    Spacer(minLength: 8)
                    revealButton
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: MPMetrics.hitTarget, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    private var valueText: some View {
        Text(Self.visibleText(value: value, isRevealed: isRevealed))
            .font(MPFont.body.monospaced())
            .foregroundStyle(MPColor.secondary)
            .textSelection(.disabled)
            .privacySensitive()
            .lineLimit(nil)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel("Giá trị bảo mật")
            .accessibilityValue(Self.accessibilityValue(value: value, isRevealed: isRevealed))
            .accessibilityIdentifier(accessibilityIdentifier)
    }

    private var revealButton: some View {
        MPButton(style: .plain, fullWidth: false, accessibilityIdentifier: "\(accessibilityIdentifier)-toggle") {
            isRevealed.toggle()
        } label: {
            Image(systemName: isRevealed ? "eye.slash" : "eye")
                .frame(width: MPMetrics.hitTarget, height: MPMetrics.hitTarget)
        }
        .accessibilityLabel(isRevealed ? hideLabel : revealLabel)
    }
}

enum MPChatComposerMode: Equatable {
    case welcome
    case conversation
}

/// Shared geometry rules for the assistant composer. The editor remains
/// content-driven: one line at rest, then bounded growth and internal scrolling.
/// The send and optional attachment controls share that first row.
enum MPChatComposerMetrics {
    static func lineLimit(mode: MPChatComposerMode, accessibilitySize: Bool) -> ClosedRange<Int> {
        accessibilitySize ? 1...3 : 1...4
    }

    static func minimumHeight(mode: MPChatComposerMode, keyboardVisible: Bool, accessibilitySize: Bool) -> CGFloat {
        MPMetrics.hitTarget
    }
}

/// Conversational input, not a note editor. Features retain the draft and own
/// request lifecycle; the base owns the writing area, action row and focus.
struct MPChatComposer: View {
    @Binding var text: String
    let isBusy: Bool
    let isEnabled: Bool
    let onSend: () -> Void
    var onCancel: (() -> Void)?
    var mode: MPChatComposerMode = .conversation
    var isKeyboardVisible = false
    var focusRequest = 0
    var dismissKeyboardRequest = 0
    var embedded = false
    var allowsEmptySend = false
    var attachmentControl: AnyView? = nil
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var visibleLineCount: ClosedRange<Int> {
        MPChatComposerMetrics.lineLimit(mode: mode, accessibilitySize: dynamicTypeSize.isAccessibilitySize)
    }

    private var sendDisabled: Bool {
        onCancel == nil && (!isEnabled || isBusy || (!allowsEmptySend && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            if let attachmentControl { attachmentControl }
            TextField("Hỏi AI về tiền của bạn…", text: $text, axis: .vertical)
                .lineLimit(visibleLineCount)
                .font(MPFont.chatBody)
                .foregroundStyle(MPColor.ink)
                .focused($focused)
                .disabled(isBusy)
                .padding(.horizontal, 4)
                .padding(.vertical, 4)
                .frame(
                    minHeight: MPChatComposerMetrics.minimumHeight(
                        mode: mode,
                        keyboardVisible: isKeyboardVisible,
                        accessibilitySize: dynamicTypeSize.isAccessibilitySize
                    ),
                    alignment: .center
                )
                .accessibilityLabel("Tin nhắn cho trợ lý")
                .accessibilityIdentifier("assistant-composer-input")
                Button {
                    if let onCancel { onCancel() }
                    else { onSend() }
                } label: {
                    MPIconImage(systemName: onCancel == nil ? MPIconCatalog.assetName(for: .send) : "stop.fill")
                        .font(MPFont.bodyEmphasis)
                        .frame(width: MPMetrics.hitTarget, height: MPMetrics.hitTarget)
                        .foregroundStyle(.white)
                        .background(MPColor.action, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(sendDisabled)
                .opacity(sendDisabled ? 0.5 : 1)
                .accessibilityLabel(onCancel == nil ? "Gửi" : "Dừng xử lý")
                .accessibilityIdentifier("assistant-composer-action")
        }
        .padding(6)
        .background(embedded ? Color.clear : MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.groupedSurfaceCornerRadius, style: .continuous))
        .overlay {
            if !embedded {
                RoundedRectangle(cornerRadius: MPMetrics.groupedSurfaceCornerRadius, style: .continuous)
                    .stroke(focused ? MPColor.action : MPColor.line, lineWidth: MPMetrics.inputBorderWidth)
            }
        }
        // Keep a full-size accessibility anchor for the shared composer card.
        // A 1x1 overlay makes UI tests (and assistive navigation) treat the
        // card as a tiny point even though the input/action row is full-width.
        .background {
            Color.clear
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityElement()
                .accessibilityLabel("Ô nhập trợ lý")
                .accessibilityIdentifier("assistant-composer")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-composer")
        .onChange(of: focusRequest) { _, _ in focused = true }
        .onChange(of: dismissKeyboardRequest) { _, _ in focused = false }
    }
}

private struct MPFormControlModifier: ViewModifier {
    let isFocused: Bool

    func body(content: Content) -> some View {
        content
            .font(MPFont.body)
            .foregroundStyle(MPColor.ink)
            .padding(.horizontal, MPMetrics.inputHorizontalPadding)
            .frame(minHeight: MPMetrics.controlHeight)
            .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
            .overlay {
                RoundedRectangle(cornerRadius: MPMetrics.cornerRadius)
                    .stroke(isFocused ? MPColor.accent : MPColor.line, lineWidth: isFocused ? MPMetrics.inputFocusWidth : MPMetrics.inputBorderWidth)
            }
            .shadow(color: isFocused ? MPColor.successLine.opacity(0.9) : .clear, radius: isFocused ? 3 : 0)
    }
}

struct MPTextField: View {
    let title: String
    @Binding var text: String
    var placeholder: String = ""
    var error: String?
    var accessibilityIdentifier: String?
    var keyboardType: UIKeyboardType
    @FocusState private var isFocused: Bool

    init(title: String, text: Binding<String>, placeholder: String = "", error: String? = nil, accessibilityIdentifier: String? = nil, keyboardType: UIKeyboardType = .default) {
        self.title = title
        self._text = text
        self.placeholder = placeholder
        self.error = error
        self.accessibilityIdentifier = accessibilityIdentifier
        self.keyboardType = keyboardType
    }

    private var clearButtonAccessibilityIdentifier: String {
        if let accessibilityIdentifier {
            return "clear-\(accessibilityIdentifier)"
        }
        return "clear-field-\(title)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(MPFont.label)
                .foregroundStyle(MPColor.ink)
            HStack(spacing: 8) {
                Group {
                    if let accessibilityIdentifier {
                        MPUikitTextField(
                            text: $text,
                            isFocused: $isFocused,
                            placeholder: placeholder,
                            accessibilityLabel: title,
                            accessibilityIdentifier: accessibilityIdentifier,
                            keyboardType: keyboardType
                        )
                        .frame(minWidth: 0, maxWidth: .infinity, minHeight: MPMetrics.controlHeight, maxHeight: MPMetrics.controlHeight, alignment: .leading)
                    } else {
                        MPUikitTextField(
                            text: $text,
                            isFocused: $isFocused,
                            placeholder: placeholder,
                            accessibilityLabel: title,
                            accessibilityIdentifier: nil,
                            keyboardType: keyboardType
                        )
                        .frame(minWidth: 0, maxWidth: .infinity, minHeight: MPMetrics.controlHeight, maxHeight: MPMetrics.controlHeight, alignment: .leading)
                    }
                }
                if !text.isEmpty {
                    Button {
                        // Resign first so UIKit's active editing buffer cannot
                        // overwrite the cleared binding on the next run loop.
                        isFocused = false
                        text = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(MPColor.muted)
                            .frame(width: MPMetrics.hitTarget, height: MPMetrics.hitTarget)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Xóa \(title)")
                    .accessibilityIdentifier(clearButtonAccessibilityIdentifier)
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .modifier(MPFormControlModifier(isFocused: isFocused))
            .accessibilityLabel(title)
            if let error {
                Text(error)
                    .font(MPFont.bodySmall)
                    .foregroundStyle(MPColor.danger)
                    .accessibilityLabel("Lỗi: \(error)")
            }
        }
    }
}

@MainActor
private struct MPUikitTextField: UIViewRepresentable {
    @Binding var text: String
    let isFocused: FocusState<Bool>.Binding
    let placeholder: String
    let accessibilityLabel: String
    let accessibilityIdentifier: String?
    let keyboardType: UIKeyboardType

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text, isFocused: isFocused)
    }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField(frame: .zero)
        field.borderStyle = .none
        field.keyboardType = keyboardType
        field.backgroundColor = .clear
        field.font = MPFont.uiBody
        field.textColor = UIColor(MPColor.ink)
        field.placeholder = placeholder
        field.accessibilityLabel = accessibilityLabel
        field.accessibilityIdentifier = accessibilityIdentifier
        field.text = text
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.valueChanged(_:)), for: .editingChanged)
        field.addTarget(context.coordinator, action: #selector(Coordinator.editingDidBegin(_:)), for: .editingDidBegin)
        field.addTarget(context.coordinator, action: #selector(Coordinator.editingDidEnd(_:)), for: .editingDidEnd)
        field.inputAccessoryView = context.coordinator.makeInputAccessoryView(for: field)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        field.keyboardType = keyboardType
        if field.text != text {
            field.text = text
        }
        if field.placeholder != placeholder {
            field.placeholder = placeholder
        }
        if field.accessibilityLabel != accessibilityLabel {
            field.accessibilityLabel = accessibilityLabel
        }
        if field.accessibilityIdentifier != accessibilityIdentifier {
            field.accessibilityIdentifier = accessibilityIdentifier
        }
        // Do not force first-responder state from SwiftUI updates. Text input
        // events can update the binding per keystroke; forcing focus here can
        // resign the native field after the first character.
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        private var text: Binding<String>
        private var isFocused: FocusState<Bool>.Binding
        private weak var field: UITextField?

        init(text: Binding<String>, isFocused: FocusState<Bool>.Binding) {
            self.text = text
            self.isFocused = isFocused
        }

        @objc func valueChanged(_ sender: UITextField) {
            text.wrappedValue = sender.text ?? ""
        }

        func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            guard let current = textField.text, let swiftRange = Range(range, in: current) else {
                return true
            }
            text.wrappedValue = current.replacingCharacters(in: swiftRange, with: string)
            return true
        }

        @objc func editingDidBegin(_ sender: UITextField) {
            isFocused.wrappedValue = true
        }

        @objc func editingDidEnd(_ sender: UITextField) {
            isFocused.wrappedValue = false
        }

        func makeInputAccessoryView(for field: UITextField) -> UIToolbar {
            self.field = field
            let toolbar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 0, height: 44))
            toolbar.items = [
                UIBarButtonItem(systemItem: .flexibleSpace),
                UIBarButtonItem(title: "Xong", style: .done, target: self, action: #selector(done(_:)))
            ]
            toolbar.sizeToFit()
            return toolbar
        }

        @objc private func done(_ sender: UIBarButtonItem) {
            isFocused.wrappedValue = false
            field?.resignFirstResponder()
        }
    }
}

/// Money, quantity, count and percentage share field appearance but not parsers.
/// Keep raw binding text so an invalid paste cannot silently become a valid sum.
struct MPNumberField: View {
    let title: String
    @Binding var text: String
    let kind: MPNumberInputKind
    var placeholder: String = ""
    var accessibilityIdentifier: String?

    var body: some View {
        MPTextField(
            title: title, text: $text, placeholder: placeholder,
            error: !text.isEmpty && kind.normalized(text) == nil ? validationMessage : nil,
            accessibilityIdentifier: accessibilityIdentifier,
            keyboardType: kind == .integer ? .numberPad : .decimalPad
        )
    }

    private var validationMessage: String {
        switch kind {
        case .integer: return "Nhập số nguyên không âm."
        case .decimal: return "Nhập số thập phân, dùng dấu phẩy hoặc dấu chấm."
        case .percentage: return "Nhập tỷ lệ từ 0 đến 100%."
        }
    }
}

struct MPSecureField: View {
    let title: String
    @Binding var text: String
    var placeholder: String = ""
    var accessibilityIdentifier: String?
    @FocusState private var isFocused: Bool

    init(title: String, text: Binding<String>, placeholder: String = "", accessibilityIdentifier: String? = nil) {
        self.title = title
        self._text = text
        self.placeholder = placeholder
        self.accessibilityIdentifier = accessibilityIdentifier
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(MPFont.label)
                .foregroundStyle(MPColor.ink)
            Group {
                if let accessibilityIdentifier {
                    SecureField(placeholder, text: $text)
                        .accessibilityIdentifier(accessibilityIdentifier)
                } else {
                    SecureField(placeholder, text: $text)
                }
            }
            .focused($isFocused)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .modifier(MPFormControlModifier(isFocused: isFocused))
            .accessibilityLabel(title)
        }
    }
}

@MainActor
struct MPNumberPadTextField: UIViewRepresentable {
    enum Presentation: Equatable {
        case control
        case groupedControl
        case transactionAmount
    }

    @Binding var text: String
    let placeholder: String
    let accessibilityLabel: String
    var presentation: Presentation = .control
    var accessibilityIdentifier: String?
    /// Non-nil gives the keyboard a ± key. `text` stays the magnitude.
    var isNegative: Binding<Bool>? = nil
    /// Opens the keypad as soon as the field appears, for forms where the amount comes first.
    var autoFocus = false

    private var displayValue: String {
        Self.signed(Self.display(text, presentation: presentation), negative: isNegative?.wrappedValue == true)
    }

    fileprivate static func signed(_ display: String, negative: Bool) -> String {
        negative ? "-" + display : display
    }

    fileprivate static func display(_ raw: String, presentation: Presentation) -> String {
        if presentation == .groupedControl {
            return MPFormat.groupedIntegerDisplay(raw, isEditing: false)
        }
        guard presentation != .control, let amount = MPFormat.parseNonNegativeInteger(raw) else { return raw }
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "vi_VN")
        formatter.numberStyle = .decimal
        formatter.groupingSeparator = "."
        formatter.groupingSize = 3
        formatter.maximumFractionDigits = 0
        return formatter.string(from: NSNumber(value: amount)) ?? raw
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text, presentation: presentation, isNegative: isNegative)
    }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField(frame: .zero)
        field.borderStyle = .none
        field.keyboardType = .numberPad
        field.placeholder = placeholder
        field.accessibilityLabel = accessibilityLabel
        field.accessibilityIdentifier = accessibilityIdentifier
        field.text = displayValue
        let leftInset = presentation == .transactionAmount ? 0 : MPMetrics.inputHorizontalPadding
        field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: leftInset, height: 1))
        field.leftViewMode = leftInset > 0 ? .always : .never
        field.delegate = context.coordinator
        context.coordinator.applyStyle(to: field, focused: false, presentation: presentation)
        field.addTarget(context.coordinator, action: #selector(Coordinator.valueChanged(_:)), for: .editingChanged)
        field.addTarget(context.coordinator, action: #selector(Coordinator.editingDidBegin(_:)), for: .editingDidBegin)
        field.addTarget(context.coordinator, action: #selector(Coordinator.editingDidEnd(_:)), for: .editingDidEnd)
        context.coordinator.attachKeypad(to: field)
        if autoFocus {
            // Wait for the presentation to finish, otherwise the field is not yet in a window.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak field] in field?.becomeFirstResponder() }
        }
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.presentation = presentation
        context.coordinator.sync(isNegative: isNegative)
        // While the keypad owns the draft (including a pending calculation) the field must not be rewritten.
        let keypadDisplay = context.coordinator.keypadDisplay(matching: text)
        let targetDisplay = keypadDisplay ?? (presentation == .groupedControl && field.isFirstResponder ? text : displayValue)
        if field.text != targetDisplay {
            field.text = targetDisplay
            if field.isFirstResponder, let end = field.position(from: field.beginningOfDocument, offset: field.text?.utf16.count ?? 0) {
                field.selectedTextRange = field.textRange(from: end, to: end)
            }
        }
        if field.accessibilityLabel != accessibilityLabel {
            field.accessibilityLabel = accessibilityLabel
        }
        if field.accessibilityIdentifier != accessibilityIdentifier {
            field.accessibilityIdentifier = accessibilityIdentifier
        }
        context.coordinator.applyStyle(to: field, focused: field.isFirstResponder, presentation: presentation)
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        private var text: Binding<String>
        var presentation: MPNumberPadTextField.Presentation
        private weak var field: UITextField?

        private var isNegative: Binding<Bool>?
        // Cached so a key handled before the next SwiftUI update still sees the new sign.
        private var negative: Bool

        init(text: Binding<String>, presentation: MPNumberPadTextField.Presentation, isNegative: Binding<Bool>? = nil) {
            self.text = text
            self.presentation = presentation
            self.isNegative = isNegative
            self.negative = isNegative?.wrappedValue == true
        }

        func sync(isNegative: Binding<Bool>?) {
            self.isNegative = isNegative
            negative = isNegative?.wrappedValue == true
        }

        private let keyboardState = MPAmountKeyboardState()
        private var expression: MPAmountExpression?
        private var published: String?
        private var publishedNegative = false

        func attachKeypad(to field: UITextField) {
            self.field = field
            field.inputView = MPAmountKeyboardView(state: keyboardState) { [weak self, weak field] key in
                guard let self, let field else { return }
                self.press(key, in: field)
            }
        }

        /// The keypad draft, while it is still what produced the bound amount.
        func keypadDisplay(matching value: String) -> String? {
            guard let expression, published == value, publishedNegative == negative else {
                self.expression = nil
                keyboardState.isPending = false
                return nil
            }
            return expression.display
        }

        private var currentExpression: MPAmountExpression {
            if let expression, published == text.wrappedValue { return expression }
            let value = text.wrappedValue
            return MPAmountExpression(raw: negative ? "−" + value : value, isSigned: isNegative != nil)
        }

        func press(_ key: String, in sender: UITextField) {
            var next = currentExpression
            keyboardState.message = nil
            switch key {
            case "XONG":
                sender.resignFirstResponder()
                return
            case "=":
                if !next.evaluate() {
                    keyboardState.message = next.isSigned ? "Kết quả phải là số nguyên." : "Kết quả phải là số nguyên không âm."
                }
            default:
                next.press(key)
            }
            apply(next, to: sender)
        }

        private func apply(_ next: MPAmountExpression, to sender: UITextField) {
            expression = next
            keyboardState.isPending = next.isPending
            if let isNegative {
                negative = next.startsNegative
                isNegative.wrappedValue = negative
            }
            let amount = next.value.map { String($0.magnitude) } ?? ""
            published = amount
            publishedNegative = negative
            text.wrappedValue = amount
            let display = next.display
            if sender.text != display {
                sender.text = display
                let end = sender.endOfDocument
                sender.selectedTextRange = sender.textRange(from: end, to: end)
            }
        }

        private func finishCalculation(in sender: UITextField) {
            guard var pending = expression, pending.isPending, pending.evaluate() else { return }
            apply(pending, to: sender)
        }

        private func show(_ display: String, in sender: UITextField) {
            let target = MPNumberPadTextField.signed(display, negative: negative)
            guard sender.text != target else { return }
            sender.text = target
            let end = sender.endOfDocument
            sender.selectedTextRange = sender.textRange(from: end, to: end)
        }

        private static func canonicalGroupedDraft(_ raw: String) -> String? {
            if raw.utf8.allSatisfy({ (48...57).contains($0) }) {
                guard MPFormat.parseNonNegativeInteger(raw) != nil else { return nil }
                return raw
            }
            return MPFormat.normalizedGroupedVNDInput(raw)
        }

        @objc func valueChanged(_ sender: UITextField) {
            let value = sender.text ?? ""
            switch presentation {
            case .transactionAmount:
                let digits = value.filter(\.isNumber)
                // Group now, not in a later SwiftUI update: rewriting the field while more
                // keys are in flight silently drops them.
                show(MPNumberPadTextField.display(digits, presentation: presentation), in: sender)
                text.wrappedValue = digits
            case .groupedControl:
                text.wrappedValue = MPFormat.normalizedGroupedVNDInput(value) ?? value
            case .control:
                text.wrappedValue = value
            }
        }

        func textField(_ sender: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            if let expression, expression.isPending {
                if string.isEmpty {
                    press("⌫", in: sender)
                } else {
                    for character in string where character.isNumber || MPAmountExpression.operators.contains(character) {
                        press(String(character), in: sender)
                    }
                }
                return false
            }
            guard presentation == .groupedControl,
                  let current = sender.text,
                  let swiftRange = Range(range, in: current) else {
                return true
            }
            let isEditingRawDigits = sender.isFirstResponder
            if !isEditingRawDigits && current != text.wrappedValue && !string.isEmpty && string.filter(\.isNumber).count != string.count {
                return true
            }
            let currentRaw = Self.canonicalGroupedDraft(current) ?? text.wrappedValue
            let startOffset = current[..<swiftRange.lowerBound].filter(\.isNumber).count
            let selectedLength = current[swiftRange].filter(\.isNumber).count
            guard let start = currentRaw.index(currentRaw.startIndex, offsetBy: startOffset, limitedBy: currentRaw.endIndex),
                  let end = currentRaw.index(start, offsetBy: selectedLength, limitedBy: currentRaw.endIndex) else {
                return false
            }
            let replacement = string.filter(\.isNumber)
            var candidateRaw = currentRaw
            candidateRaw.replaceSubrange(start..<end, with: replacement)
            let normalized: String
            if string.isEmpty || string.utf8.allSatisfy({ (48...57).contains($0) }) {
                guard let canonical = Self.canonicalGroupedDraft(candidateRaw) else { return false }
                normalized = canonical
            } else {
                let candidate = current.replacingCharacters(in: swiftRange, with: string)
                guard let canonical = Self.canonicalGroupedDraft(candidate) else { return false }
                normalized = canonical
            }
            text.wrappedValue = normalized
            sender.text = MPFormat.groupedIntegerDisplay(normalized, isEditing: isEditingRawDigits)
            let prefixDigits = current[..<swiftRange.lowerBound].filter(\.isNumber).count
            let replacementDigits = replacement.count
            let caretOffset = prefixDigits + replacementDigits
            if let position = sender.position(from: sender.beginningOfDocument, offset: isEditingRawDigits ? caretOffset : sender.text?.utf16.count ?? 0) {
                sender.selectedTextRange = sender.textRange(from: position, to: position)
            }
            return false
        }

        @objc func editingDidBegin(_ sender: UITextField) {
            if presentation == .groupedControl {
                sender.text = text.wrappedValue
                let position = sender.endOfDocument
                sender.selectedTextRange = sender.textRange(from: position, to: position)
            }
            applyStyle(to: sender, focused: true, presentation: presentation)
        }

        @objc func editingDidEnd(_ sender: UITextField) {
            finishCalculation(in: sender)
            if expression != nil {
                applyStyle(to: sender, focused: false, presentation: presentation)
                return
            }
            if presentation == .groupedControl {
                if let normalized = Self.canonicalGroupedDraft(sender.text ?? "") {
                    text.wrappedValue = normalized
                    sender.text = MPFormat.groupedIntegerDisplay(normalized, isEditing: false)
                } else {
                    sender.text = MPFormat.groupedIntegerDisplay(text.wrappedValue, isEditing: false)
                }
            }
            applyStyle(to: sender, focused: false, presentation: presentation)
        }

        func applyStyle(to field: UITextField, focused: Bool, presentation: MPNumberPadTextField.Presentation) {
            field.backgroundColor = UIColor(MPColor.surface)
            field.textColor = UIColor(MPColor.ink)
            switch presentation {
            case .control, .groupedControl:
                field.font = MPFont.uiBody
                field.layer.cornerRadius = MPMetrics.cornerRadius
                field.layer.borderWidth = focused ? MPMetrics.inputFocusWidth : MPMetrics.inputBorderWidth
                field.layer.borderColor = UIColor(focused ? MPColor.accent : MPColor.line).cgColor
                field.layer.shadowColor = UIColor(MPColor.successLine).cgColor
                field.layer.shadowOpacity = focused ? 0.9 : 0
                field.layer.shadowRadius = focused ? 3 : 0
            case .transactionAmount:
                field.backgroundColor = .clear
                field.font = UIFont.systemFont(ofSize: 34, weight: .semibold)
                field.layer.cornerRadius = 0
                field.layer.borderWidth = 0
                field.layer.borderColor = UIColor.clear.cgColor
                field.layer.shadowOpacity = 0
                field.layer.shadowRadius = 0
            }
        }
    }
}

/// Integer-safe calculator used by every VND amount field. The parser is
/// deliberately small and never evaluates executable input: only digits and
/// the four supported arithmetic operators are accepted, with multiplication
/// and division taking precedence over addition and subtraction.
enum MPAmountCalculator {
    static let maximumExpressionLength = 80

    static func calculate(_ expression: String, allowingNegative: Bool = false) -> Int64? {
        guard expression.count <= maximumExpressionLength else { return nil }
        // A signed amount may start with a minus: read it as "0 − …".
        let startsNegative = allowingNegative && (expression.first == "-" || expression.first == "−")
        let characters = Array(startsNegative ? "0" + expression : expression)
        guard !characters.isEmpty else { return nil }

        var numbers: [Int64] = []
        var operators: [Character] = []
        var current = ""
        for character in characters {
            if character.isNumber {
                current.append(character)
                continue
            }
            guard "+−-×÷".contains(character), !current.isEmpty,
                  let value = Int64(current) else { return nil }
            numbers.append(value)
            operators.append(character)
            current = ""
        }
        guard !current.isEmpty, let last = Int64(current), numbers.count == operators.count else { return nil }
        numbers.append(last)

        var term = numbers[0]
        var total: Int64 = 0
        var sign: Int64 = 1
        for index in operators.indices {
            let value = numbers[index + 1]
            switch operators[index] {
            case "×":
                let result = term.multipliedReportingOverflow(by: value)
                guard !result.overflow else { return nil }
                term = result.partialValue
            case "÷":
                guard value != 0, !(term == Int64.min && value == -1), term % value == 0 else { return nil }
                term /= value
            case "+", "−", "-":
                let signedTerm: Int64
                if sign == 1 {
                    signedTerm = term
                } else {
                    let negated = term.multipliedReportingOverflow(by: -1)
                    guard !negated.overflow else { return nil }
                    signedTerm = negated.partialValue
                }
                let subtotal = total.addingReportingOverflow(signedTerm)
                guard !subtotal.overflow else { return nil }
                total = subtotal.partialValue
                term = value
                sign = operators[index] == "+" ? 1 : -1
            default:
                return nil
            }
        }

        let signedTerm: Int64
        if sign == 1 {
            signedTerm = term
        } else {
            let negated = term.multipliedReportingOverflow(by: -1)
            guard !negated.overflow else { return nil }
            signedTerm = negated.partialValue
        }
        let result = total.addingReportingOverflow(signedTerm)
        guard !result.overflow, result.partialValue != Int64.min, allowingNegative || result.partialValue >= 0 else { return nil }
        return result.partialValue
    }

    static func display(_ expression: String) -> String {
        expression.isEmpty ? "0" : expression
    }
}

/// What the owner has typed on the amount keypad: a number, or a calculation not yet evaluated.
struct MPAmountExpression: Equatable {
    static let operators = "+−×÷"
    private static let maximumDigits = 15

    private(set) var raw: String
    let isSigned: Bool

    init(raw: String, isSigned: Bool) {
        self.raw = raw.replacingOccurrences(of: "-", with: "−")
        self.isSigned = isSigned
    }

    /// A leading minus is a sign; any later operator is a calculation still to be run.
    var isPending: Bool { raw.dropFirst().contains { Self.operators.contains($0) } }

    var startsNegative: Bool { raw.first == "−" }

    /// Nil while a calculation is pending, so an amount the owner has not seen can never be saved.
    var value: Int64? {
        guard !isPending else { return nil }
        return Int64(raw.replacingOccurrences(of: "−", with: "-"))
    }

    var display: String {
        var result = ""
        var number = ""
        for (index, character) in raw.enumerated() {
            if Self.operators.contains(character) {
                result += Self.grouped(number)
                number = ""
                result.append(index == 0 && character == "−" ? "-" : character)
            } else {
                number.append(character)
            }
        }
        return result + Self.grouped(number)
    }

    private static func grouped(_ digits: String) -> String {
        guard digits.count > 3, digits.first != "0", digits.allSatisfy(\.isNumber) else { return digits }
        var result = ""
        for (offset, digit) in digits.reversed().enumerated() {
            if offset > 0, offset % 3 == 0 { result.append(".") }
            result.append(digit)
        }
        return String(result.reversed())
    }

    mutating func press(_ key: String) {
        switch key {
        case "C":
            raw = ""
        case "⌫":
            if !raw.isEmpty { raw.removeLast() }
        case "+", "−", "×", "÷":
            if raw.isEmpty {
                if isSigned, key == "−" { raw = "−" }
                return
            }
            if let last = raw.last, Self.operators.contains(last) {
                if raw.count == 1 { return }
                raw.removeLast()
            }
            append(key)
        default:
            // "," stays on the keypad for layout only: VND amounts are whole numbers.
            guard !key.isEmpty, key.allSatisfy(\.isNumber) else { return }
            let current = raw.reversed().prefix { $0.isNumber }.count
            if current == 0, key.allSatisfy({ $0 == "0" }), key.count > 1 { return }
            if current == 1, raw.last == "0" { raw.removeLast() }
            guard current + key.count <= Self.maximumDigits else { return }
            append(key)
        }
    }

    private mutating func append(_ text: String) {
        guard raw.count + text.count <= MPAmountCalculator.maximumExpressionLength else { return }
        raw += text
    }

    /// Runs the pending calculation. A trailing operator is dropped first.
    @discardableResult
    mutating func evaluate() -> Bool {
        var candidate = raw
        if candidate.count > 1, let last = candidate.last, Self.operators.contains(last) { candidate.removeLast() }
        guard let result = MPAmountCalculator.calculate(candidate, allowingNegative: isSigned) else { return false }
        raw = String(result).replacingOccurrences(of: "-", with: "−")
        return true
    }
}

@MainActor
final class MPAmountKeyboardState: ObservableObject {
    @Published var isPending = false
    @Published var message: String?
}

/// Calculator keypad that replaces the system keyboard under every VND amount field.
struct MPAmountKeyboard: View {
    @ObservedObject var state: MPAmountKeyboardState
    let onKey: (String) -> Void

    private static let rows: [[String]] = [["C", "÷", "×", "⌫"], ["7", "8", "9", "−"], ["4", "5", "6", "+"]]
    static let keyHeight: CGFloat = 46
    static let spacing: CGFloat = 6

    var body: some View {
        VStack(spacing: Self.spacing) {
            if let message = state.message {
                MPStatusMessage(text: message, tone: .danger)
            }
            ForEach(Self.rows, id: \.self) { row in
                HStack(spacing: Self.spacing) { ForEach(row, id: \.self) { key($0) } }
            }
            HStack(spacing: Self.spacing) {
                VStack(spacing: Self.spacing) {
                    HStack(spacing: Self.spacing) { ForEach(["1", "2", "3"], id: \.self) { key($0) } }
                    HStack(spacing: Self.spacing) { ForEach(["0", "000", ","], id: \.self) { key($0) } }
                }
                .containerRelativeFrame(.horizontal) { width, _ in (width - Self.spacing * 5) * 0.75 + Self.spacing * 2 }
                key(state.isPending ? "=" : "XONG", style: .primary, height: Self.keyHeight * 2 + Self.spacing)
            }
        }
        .padding(Self.spacing)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(MPColor.surface)
    }

    private func key(_ title: String, style: MPButtonStyle = .key, height: CGFloat = MPAmountKeyboard.keyHeight) -> some View {
        MPButton(style: style, fullWidth: true, action: { onKey(title) }) {
            Group {
                if title == "⌫" { Image(systemName: "delete.left") } else { Text(title == "XONG" ? "Xong" : title) }
            }
            .frame(maxWidth: .infinity, minHeight: height)
        }
        .frame(height: height)
        .accessibilityLabel(title == "⌫" ? "Xóa số cuối" : title)
        .accessibilityIdentifier("amount-key-\(title == "⌫" ? "backspace" : title.lowercased())")
    }
}

final class MPAmountKeyboardView: UIView {
    private let host: UIHostingController<MPAmountKeyboard>
    private static let contentHeight = MPAmountKeyboard.keyHeight * 5 + MPAmountKeyboard.spacing * 6

    init(state: MPAmountKeyboardState, onKey: @escaping (String) -> Void) {
        host = UIHostingController(rootView: MPAmountKeyboard(state: state, onKey: onKey))
        // A fixed frame that includes the home-indicator area, so forms avoid exactly what is covered.
        let bottomInset = UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow?.safeAreaInsets.bottom }.first ?? 0
        super.init(frame: CGRect(x: 0, y: 0, width: 0, height: Self.contentHeight + bottomInset))
        autoresizingMask = .flexibleWidth
        backgroundColor = UIColor(MPColor.surface)
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        host.view.frame = CGRect(x: 0, y: 0, width: bounds.width, height: Self.contentHeight)
        host.view.autoresizingMask = .flexibleWidth
        addSubview(host.view)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
}

struct MPAmountField: View {
    enum Presentation: Equatable {
        case standard
        case transaction
    }

    let title: String
    @Binding var text: String
    var error: String?
    var presentation: Presentation = .standard
    var groupsDigits: Bool = false
    var accessibilityIdentifier: String?
    var isNegative: Binding<Bool>? = nil
    var autoFocus = false

    var body: some View {
        Group {
            if presentation == .transaction {
                HStack(alignment: .center, spacing: 10) {
                    Text("VND")
                        .font(MPFont.label)
                        .foregroundStyle(MPColor.secondary)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 40)
                        .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
                        .overlay {
                            RoundedRectangle(cornerRadius: MPMetrics.cornerRadius)
                                .stroke(MPColor.line, lineWidth: MPMetrics.inputBorderWidth)
                        }
                        .accessibilityIdentifier("\(title)-currency")
                    VStack(alignment: .leading, spacing: 1) {
                        Text(title)
                            .font(MPFont.bodySmall)
                            .foregroundStyle(MPColor.secondary)
                        MPNumberPadTextField(
                            text: $text,
                            placeholder: "0",
                            accessibilityLabel: title,
                            presentation: .transactionAmount,
                            accessibilityIdentifier: accessibilityIdentifier,
                            isNegative: isNegative,
                            autoFocus: autoFocus
                        )
                        .frame(maxWidth: .infinity, minHeight: 50)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 4)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    Text(title)
                        .font(MPFont.label)
                        .foregroundStyle(MPColor.ink)
                    HStack(alignment: .center, spacing: 8) {
                        MPNumberPadTextField(
                            text: $text,
                            placeholder: "0",
                            accessibilityLabel: title,
                            presentation: groupsDigits ? .groupedControl : .control,
                            accessibilityIdentifier: accessibilityIdentifier,
                            isNegative: isNegative
                        )
                            .frame(maxWidth: .infinity, minHeight: MPMetrics.controlHeight, maxHeight: MPMetrics.controlHeight)
                        MPText("VND", style: .secondary)
                            .accessibilityIdentifier("\(title)-currency")
                    }
                }
            }
            if let error {
                Text(error)
                    .font(MPFont.bodySmall)
                    .foregroundStyle(MPColor.danger)
                    .accessibilityLabel("Lỗi: \(error)")
            }
        }
    }
}

/// Reference transaction row used by high-frequency forms. The row owns the
/// icon/title/value/chevron geometry so selectors and inline actions do not
/// drift between screens.
struct MPFormRowLabel: View {
    let title: String
    let iconName: String
    let value: String
    var isEnabled: Bool = true
    var showsDisclosure: Bool = true

    var body: some View {
        HStack(spacing: 16) {
            // Category rows pass a bundled asset name, which a plain system image draws as nothing.
            MPIconImage(systemName: iconName)
                .font(MPFont.bodyEmphasis)
                .foregroundStyle(isEnabled ? MPColor.ink : MPColor.muted)
                .frame(width: MPMetrics.hitTarget, height: MPMetrics.hitTarget)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(MPFont.body)
                    .foregroundStyle(isEnabled ? MPColor.ink : MPColor.muted)
                    .lineLimit(1)
                if !value.isEmpty {
                    Text(value)
                        .font(MPFont.bodySmall)
                        .foregroundStyle(isEnabled ? MPColor.secondary : MPColor.muted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if showsDisclosure {
                Image(systemName: "chevron.right")
                    .font(MPFont.labelSmall)
                    .foregroundStyle(isEnabled ? MPColor.secondary : MPColor.muted)
            }
        }
        .frame(minHeight: MPMetrics.controlHeight)
        .contentShape(Rectangle())
    }
}

/// Tappable semantic form row. Keep the action outside the label so a row can
/// be used as a Menu label without making the menu trigger itself a nested
/// button.
struct MPFormRow: View {
    static let minimumHitTarget = MPMetrics.hitTarget

    let title: String
    let iconName: String
    let value: String
    var isEnabled: Bool = true
    var accessibilityIdentifier: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            MPFormRowLabel(title: title, iconName: iconName, value: value, isEnabled: isEnabled)
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .accessibilityLabel(value.isEmpty ? title : "\(title): \(value)")
        .accessibilityIdentifier(accessibilityIdentifier ?? "form-row-\(title)")
    }
}

/// Sheet-local text. The editor observes it itself, so typing never waits for the screen
/// behind the sheet to redraw; a late redraw there writes older text over the keys in flight.
final class MPTextDraft: ObservableObject {
    @Published var value = ""
}

private struct MPTextDraftEditor: View {
    let title: String
    let placeholder: String
    @ObservedObject var draft: MPTextDraft

    var body: some View {
        MPTextEditor(title: title, text: $draft.value, placeholder: placeholder)
    }
}

/// A free-text line inside a grouped form: a row showing the value, edited in a bottom sheet.
struct MPTextSheetRow: View {
    let title: String
    let sheetTitle: String
    var iconName: String = "text.alignleft"
    /// Shown on the row while the value is empty.
    let emptyValue: String
    var placeholder: String = ""
    @Binding var text: String
    let rowIdentifier: String
    let sheetIdentifier: String
    let saveTitle: String
    let saveIdentifier: String
    @State private var isPresented = false
    @StateObject private var draft = MPTextDraft()

    private var rowValue: String {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? emptyValue : text
    }

    var body: some View {
        MPFormRow(title: title, iconName: iconName, value: rowValue, accessibilityIdentifier: rowIdentifier) {
            draft.value = text
            isPresented = true
        }
        .mpFormBottomSheet(isPresented: $isPresented, title: sheetTitle, accessibilityIdentifier: sheetIdentifier, onClose: { isPresented = false }) {
            MPTextDraftEditor(title: title, placeholder: placeholder, draft: draft)
        } footer: {
            MPButton(saveTitle) {
                text = draft.value
                isPresented = false
            }
            .accessibilityIdentifier(saveIdentifier)
        }
    }
}

struct MPTextEditor: View {
    let title: String
    @Binding var text: String
    var placeholder: String = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(MPFont.label)
                .foregroundStyle(MPColor.ink)
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text(placeholder)
                        .font(MPFont.body)
                        .foregroundStyle(MPColor.secondary)
                        .padding(12)
                }
                TextEditor(text: $text)
                    .focused($isFocused)
                    .frame(minHeight: 110)
                    .padding(8)
                    .scrollContentBackground(.hidden)
            }
            .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
            .overlay {
                RoundedRectangle(cornerRadius: MPMetrics.cornerRadius)
                    .stroke(isFocused ? MPColor.accent : MPColor.line, lineWidth: isFocused ? MPMetrics.inputFocusWidth : MPMetrics.inputBorderWidth)
            }
            .shadow(color: isFocused ? MPColor.successLine.opacity(0.9) : .clear, radius: isFocused ? 3 : 0)
            .accessibilityLabel(title)
        }
    }
}

struct MPOptionalDateField: View {
    let title: String
    @Binding var value: String
    var timeZone: String = TimeZone.current.identifier
    let accessibilityIdentifier: String

    private var zone: TimeZone { TimeZone(identifier: timeZone) ?? .current }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            MPCheckboxRow(title: title, isSelected: !value.isEmpty, accessibilityIdentifier: "optional-date-toggle-\(accessibilityIdentifier)") {
                value = value.isEmpty ? MPFormat.todayISO(timeZone: zone) : ""
            }
            if value.isEmpty {
                MPText("Không giới hạn ngày", style: .secondary)
            } else {
                MPDateField(title: title, date: Binding(
                    get: { MPFormat.parseCalendarDate(value, timeZone: zone) ?? Date() },
                    set: { value = MPFormat.calendarDateString($0, timeZone: zone) }
                ), timeZone: timeZone, showsTitle: false)
            }
        }
    }
}

struct MPDateField: View {
    let title: String
    @Binding var date: Date
    var timeZone: String = TimeZone.current.identifier
    var showsTitle: Bool
    @State private var calendarPresented = false
    @State private var calendarSelection: Date

    init(title: String, date: Binding<Date>, timeZone: String = TimeZone.current.identifier, showsTitle: Bool = true) {
        self.title = title
        self._date = date
        self.timeZone = timeZone
        self.showsTitle = showsTitle
        _calendarSelection = State(initialValue: date.wrappedValue)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if showsTitle {
                Text(title)
                    .font(MPFont.label)
                    .foregroundStyle(MPColor.ink)
            }
            MPButton(style: .plain, fullWidth: true) {
                calendarSelection = date
                calendarPresented = true
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "calendar")
                        .foregroundStyle(MPColor.action)
                    Text(MPDateStepper.displayLabel(for: date, timeZone: timeZone))
                        .font(MPFont.body)
                        .foregroundStyle(MPColor.ink)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(MPFont.label)
                        .foregroundStyle(MPColor.secondary)
                }
                .padding(.horizontal, MPMetrics.inputHorizontalPadding)
                .frame(minHeight: MPMetrics.controlHeight)
                .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
                .overlay {
                    RoundedRectangle(cornerRadius: MPMetrics.cornerRadius)
                        .stroke(MPColor.line, lineWidth: MPMetrics.inputBorderWidth)
                }
            }
            .accessibilityLabel(title)
            .accessibilityValue(MPDateStepper.displayLabel(for: date, timeZone: timeZone))
            .accessibilityIdentifier("date-field-\(title)")
        }
        .mpFullScreenCover(isPresented: $calendarPresented) {
            MPDateCalendarSheet(
                date: $calendarSelection,
                timeZone: timeZone,
                onCancel: { calendarPresented = false },
                onDone: {
                    date = calendarSelection
                    calendarPresented = false
                }
            )
        }
    }
}

/// Account-local date control matching the Stitch transaction editor. The
/// date label is exposed as a pure helper so contract tests can pin the
/// timezone/locale behavior without rendering a view.
struct MPDateStepper: View {
    let date: Date
    let timeZone: String
    let onPrevious: () -> Void
    let onNext: () -> Void
    let onSelect: ((Date) -> Void)?
    var accessibilityIdentifier: String = "date-stepper"
    /// Names the date when the screen would not otherwise say what it is.
    var title: String?
    @State private var calendarPresented = false
    @State private var calendarSelection: Date

    init(
        date: Date,
        timeZone: String,
        onPrevious: @escaping () -> Void,
        onNext: @escaping () -> Void,
        onSelect: ((Date) -> Void)? = nil,
        accessibilityIdentifier: String = "date-stepper",
        title: String? = nil
    ) {
        self.title = title
        self.date = date
        self.timeZone = timeZone
        self.onPrevious = onPrevious
        self.onNext = onNext
        self.onSelect = onSelect
        self.accessibilityIdentifier = accessibilityIdentifier
        _calendarSelection = State(initialValue: date)
    }

    static func displayLabel(for date: Date, timeZone: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "vi_VN")
        formatter.timeZone = TimeZone(identifier: timeZone) ?? .current
        formatter.dateFormat = "EEEE, dd/MM/yyyy"
        return formatter.string(from: date).capitalized(with: formatter.locale)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let title {
                MPText(title, style: .secondary)
                    .padding(.leading, MPMetrics.hitTarget + 10)
            }
            stepper
        }
    }

    private var stepper: some View {
        HStack(spacing: 10) {
            Image(systemName: "calendar")
                .font(MPFont.bodyEmphasis)
                .foregroundStyle(MPColor.ink)
                .frame(width: MPMetrics.hitTarget, height: MPMetrics.hitTarget)
            MPIconButton(systemName: "chevron.left", label: "Ngày trước", action: onPrevious)
                .accessibilityIdentifier(accessibilityIdentifier)
                .background(MPColor.row, in: Circle())
            MPButton(style: .plain, fullWidth: true) {
                calendarSelection = date
                calendarPresented = true
            } label: {
                Text(Self.displayLabel(for: date, timeZone: timeZone))
                    .font(MPFont.body)
                    .foregroundStyle(MPColor.accent)
                    .frame(maxWidth: .infinity, minHeight: MPMetrics.hitTarget)
                    .background(MPColor.row, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .accessibilityLabel(title ?? "Ngày giao dịch")
            .accessibilityIdentifier("\(accessibilityIdentifier)-calendar-button")
            MPIconButton(systemName: "chevron.right", label: "Ngày sau", action: onNext)
                .background(MPColor.row, in: Circle())
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(accessibilityIdentifier)
        .mpFullScreenCover(isPresented: $calendarPresented) {
            MPDateCalendarSheet(
                date: $calendarSelection,
                timeZone: timeZone,
                onCancel: { calendarPresented = false },
                onDone: {
                    onSelect?(calendarSelection)
                    calendarPresented = false
                }
            )
        }
    }
}

struct MPCalendarDay: Identifiable, Equatable {
    let date: Date
    let key: String
    let dayNumber: String
    let isInDisplayedMonth: Bool

    var id: String { key }
}

/// Pure month/grid rules for the Stitch calendar surface. Date-only values are
/// represented at local noon to avoid DST midnight rollovers when they cross
/// the API boundary.
enum MPCalendarGrid {
    static let weekdayLabels = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "CN"]

    static func calendar(timeZone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        calendar.firstWeekday = 2
        calendar.minimumDaysInFirstWeek = 4
        return calendar
    }

    static func localNoon(_ date: Date, timeZone: TimeZone) -> Date {
        let calendar = calendar(timeZone: timeZone)
        let components = calendar.dateComponents([.year, .month, .day], from: date)
        return calendar.date(from: DateComponents(
            timeZone: timeZone,
            year: components.year,
            month: components.month,
            day: components.day,
            hour: 12
        )) ?? date
    }

    static func monthStart(for date: Date, timeZone: TimeZone) -> Date {
        let calendar = calendar(timeZone: timeZone)
        let local = localNoon(date, timeZone: timeZone)
        return calendar.date(from: calendar.dateComponents([.year, .month], from: local)) ?? local
    }

    static func dateKey(_ date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar(timeZone: timeZone)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    static func datePreservingClock(_ source: Date, on day: Date, timeZone: TimeZone) -> Date {
        let calendar = calendar(timeZone: timeZone)
        let clock = calendar.dateComponents([.hour, .minute, .second], from: source)
        var target = calendar.dateComponents([.year, .month, .day], from: day)
        target.hour = clock.hour ?? 12
        target.minute = clock.minute ?? 0
        target.second = clock.second ?? 0
        return calendar.date(from: target) ?? day
    }

    static func monthTitle(for date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar(timeZone: timeZone)
        formatter.locale = Locale(identifier: "vi_VN")
        formatter.timeZone = timeZone
        formatter.dateFormat = "MMM yyyy"
        return formatter.string(from: monthStart(for: date, timeZone: timeZone)).lowercased(with: formatter.locale)
    }

    static func days(for date: Date, timeZone: TimeZone) -> [MPCalendarDay] {
        let calendar = calendar(timeZone: timeZone)
        let month = monthStart(for: date, timeZone: timeZone)
        let weekday = calendar.component(.weekday, from: month)
        let leadingDays = (weekday - calendar.firstWeekday + 7) % 7
        let gridStart = calendar.date(byAdding: .day, value: -leadingDays, to: month) ?? month
        let displayedMonth = calendar.component(.month, from: month)
        return (0..<42).compactMap { offset in
            guard let rawDate = calendar.date(byAdding: .day, value: offset, to: gridStart) else { return nil }
            let localDate = localNoon(rawDate, timeZone: timeZone)
            let components = calendar.dateComponents([.month, .day], from: localDate)
            guard let day = components.day else { return nil }
            return MPCalendarDay(
                date: localDate,
                key: dateKey(localDate, timeZone: timeZone),
                dayNumber: String(day),
                isInDisplayedMonth: components.month == displayedMonth
            )
        }
    }
}

/// Shared Stitch-style calendar surface opened by account-local date controls.
/// The feature owns only the selected-date effect; month arithmetic, day grid,
/// optional hour/minute selection, title, cancel/done layout and accessibility
/// IDs stay centralized here.
struct MPDateCalendarSheet: View {
    @Binding var date: Date
    let timeZone: String
    let includesTime: Bool
    let onCancel: () -> Void
    let onDone: () -> Void
    @State private var visibleMonth: Date

    init(
        date: Binding<Date>,
        timeZone: String,
        includesTime: Bool = false,
        onCancel: @escaping () -> Void,
        onDone: @escaping () -> Void
    ) {
        self._date = date
        self.timeZone = timeZone
        self.includesTime = includesTime
        self.onCancel = onCancel
        self.onDone = onDone
        _visibleMonth = State(initialValue: MPCalendarGrid.monthStart(
            for: date.wrappedValue,
            timeZone: TimeZone(identifier: timeZone) ?? .current
        ))
    }

    private var resolvedTimeZone: TimeZone {
        TimeZone(identifier: timeZone) ?? .current
    }

    private var calendar: Calendar {
        MPCalendarGrid.calendar(timeZone: resolvedTimeZone)
    }

    private var days: [MPCalendarDay] {
        MPCalendarGrid.days(for: visibleMonth, timeZone: resolvedTimeZone)
    }

    private var selectedKey: String {
        MPCalendarGrid.dateKey(date, timeZone: resolvedTimeZone)
    }

    private var todayKey: String {
        MPCalendarGrid.dateKey(Date(), timeZone: resolvedTimeZone)
    }

    var body: some View {
        ZStack {
            MPColor.ink.opacity(0.34)
                .ignoresSafeArea()
            MPSurfaceCard(style: .reference) {
                VStack(spacing: 16) {
                    HStack(spacing: 12) {
                        MPButton(style: .plain, fullWidth: false, action: onCancel) {
                            Text("Hủy")
                                .font(MPFont.body)
                                .foregroundStyle(MPColor.ink)
                        }
                        .padding(.horizontal, 12)
                        .background(MPColor.row, in: Capsule())
                        .accessibilityIdentifier("screen-close")
                        Spacer(minLength: 0)
                        MPText(includesTime ? "Chọn ngày và giờ" : "Chọn ngày", style: .title)
                            .accessibilityIdentifier(includesTime ? "screen-title-Chọn ngày và giờ" : "screen-title-Chọn ngày")
                        Spacer(minLength: 0)
                        Color.clear.frame(width: 44, height: MPMetrics.hitTarget)
                            .accessibilityHidden(true)
                    }

                    HStack(spacing: 12) {
                        MPIconButton(systemName: "chevron.left", label: "Tháng trước") {
                            visibleMonth = calendar.date(byAdding: .month, value: -1, to: visibleMonth) ?? visibleMonth
                        }
                        .background(MPColor.row, in: Circle())
                        .accessibilityIdentifier("date-calendar-previous")
                        Spacer(minLength: 0)
                        MPText(MPCalendarGrid.monthTitle(for: visibleMonth, timeZone: resolvedTimeZone), style: .title)
                            .foregroundStyle(MPColor.action)
                            .accessibilityIdentifier("date-calendar-month-title")
                        Spacer(minLength: 0)
                        MPIconButton(systemName: "chevron.right", label: "Tháng sau") {
                            visibleMonth = calendar.date(byAdding: .month, value: 1, to: visibleMonth) ?? visibleMonth
                        }
                        .background(MPColor.row, in: Circle())
                        .accessibilityIdentifier("date-calendar-next")
                    }

                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 4) {
                        ForEach(MPCalendarGrid.weekdayLabels, id: \.self) { label in
                            Text(label)
                                .font(MPFont.bodySmall.weight(.medium))
                                .foregroundStyle(MPColor.ink)
                                .frame(maxWidth: .infinity, minHeight: 30)
                        }
                    }

                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 7), spacing: 4) {
                        ForEach(days) { day in
                            let isSelected = day.key == selectedKey
                            let isToday = day.key == todayKey
                            Button {
                                select(day)
                            } label: {
                                Text(day.dayNumber)
                                    .font(MPFont.body)
                                    .foregroundStyle(isSelected ? MPColor.surface : (day.isInDisplayedMonth ? MPColor.ink : MPColor.muted))
                                    .frame(maxWidth: .infinity, minHeight: 42)
                                    .background {
                                        Circle()
                                            .fill(isSelected ? MPColor.brand : (isToday ? MPColor.row : .clear))
                                            .frame(width: 40, height: 40)
                                    }
                                    .overlay {
                                        if isToday && !isSelected {
                                            Circle()
                                                .stroke(MPColor.brand, lineWidth: 1.5)
                                                .frame(width: 38, height: 38)
                                        }
                                    }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Ngày (day.key)")
                            .accessibilityIdentifier("date-calendar-day-\(day.key)")
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                        }
                    }
                    .accessibilityIdentifier("date-calendar-picker")

                    if includesTime {
                        DatePicker("Giờ", selection: $date, displayedComponents: [.hourAndMinute])
                            .datePickerStyle(.wheel)
                            .labelsHidden()
                            .frame(height: 116)
                            .clipped()
                            .environment(\.timeZone, resolvedTimeZone)
                            .accessibilityIdentifier("date-time-calendar-time")
                    }

                    HStack {
                        MPButton("Hủy", style: .secondary, fullWidth: false, action: onCancel)
                            .accessibilityIdentifier("date-calendar-cancel")
                        Spacer(minLength: 8)
                        MPButton("Xong", action: onDone)
                            .accessibilityIdentifier("date-calendar-done")
                    }
                }
            }
            .padding(.horizontal, 20)
        }
        .background(MPColor.canvas.ignoresSafeArea())
    }

    private func select(_ day: MPCalendarDay) {
        guard includesTime else {
            date = day.date
            return
        }
        date = MPCalendarGrid.datePreservingClock(date, on: day.date, timeZone: resolvedTimeZone)
    }
}

struct MPDateTimeField: View {
    let title: String
    @Binding var date: Date
    let timeZone: String
    @State private var pickerPresented = false
    @State private var selection: Date

    init(title: String, date: Binding<Date>, timeZone: String = TimeZone.current.identifier) {
        self.title = title
        self._date = date
        self.timeZone = timeZone
        _selection = State(initialValue: date.wrappedValue)
    }

    static func displayLabel(for date: Date, timeZone: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "vi_VN")
        formatter.timeZone = TimeZone(identifier: timeZone) ?? .current
        formatter.dateFormat = "EEEE, dd/MM/yyyy HH:mm"
        return formatter.string(from: date).capitalized(with: formatter.locale)
    }

    var body: some View {
        MPButton(style: .plain, fullWidth: true) {
            selection = date
            pickerPresented = true
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "calendar.badge.clock")
                    .foregroundStyle(MPColor.ink)
                    .frame(width: MPMetrics.hitTarget, height: MPMetrics.hitTarget)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(MPFont.bodySmall)
                        .foregroundStyle(MPColor.secondary)
                    Text(Self.displayLabel(for: date, timeZone: timeZone))
                        .font(MPFont.body)
                        .foregroundStyle(MPColor.accent)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .foregroundStyle(MPColor.secondary)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: MPMetrics.controlHeight, alignment: .leading)
            .background(MPColor.row, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
        }
        .accessibilityLabel(title)
        .accessibilityIdentifier("datetime-field-\(title)")
        .mpFullScreenCover(isPresented: $pickerPresented) {
            MPDateCalendarSheet(
                date: $selection,
                timeZone: timeZone,
                includesTime: true,
                onCancel: { pickerPresented = false },
                onDone: {
                    date = selection
                    pickerPresented = false
                }
            )
        }
    }
}

struct MPDateRangePicker: View {
    @Binding var start: Date
    @Binding var end: Date
    let timeZone: String

    init(start: Binding<Date>, end: Binding<Date>, timeZone: String = TimeZone.current.identifier) {
        self._start = start
        self._end = end
        self.timeZone = timeZone
    }

    var body: some View {
        VStack(spacing: 8) {
            MPDateField(title: "Từ ngày", date: $start, timeZone: timeZone)
            MPDateField(title: "Đến ngày", date: $end, timeZone: timeZone)
        }
    }
}

/// Keeps wire values stable while presenting the semantic labels used by the
/// Vietnamese web UI. Unknown values intentionally fall back to the raw value
/// so a newly-added backend enum is still visible and selectable.
enum MPSelectionLabels {
    static func display(for value: String) -> String {
        switch value {
        case "expense": return "Chi"
        case "income": return "Thu"
        case "basic": return "Thông thường"
        case "goal": return "Tiết kiệm"
        case "credit": return "Tín dụng"
        case "none": return "Không đặt"
        case "fixed": return "Số tiền cố định"
        case "percent": return "Phần trăm thu nhập"
        case "daily": return "Mỗi ngày"
        case "weekly": return "Mỗi tuần"
        case "monthly": return "Mỗi tháng"
        case "yearly": return "Mỗi năm"
        case "buy": return "Mua"
        case "sell": return "Bán"
        case "purchase": return "Mua hàng"
        case "refund": return "Hoàn tiền"
        case "fee": return "Phí"
        case "interest": return "Lãi"
        case "payment": return "Thanh toán"
        case "paid": return "Đã thanh toán"
        case "partial": return "Đã trả một phần"
        case "overdue": return "Đã quá hạn"
        case "due": return "Đang đến hạn"
        case "not_configured": return "Chưa cấu hình"
        case "open": return "Mở"
        case "triaged": return "Đã phân loại"
        case "in_progress": return "Đang xử lý"
        case "rejected": return "Từ chối"
        case "increase": return "Tăng"
        case "decrease": return "Giảm"
        case "bug": return "Lỗi"
        case "feature": return "Tính năng"
        case "improvement": return "Cải thiện"
        case "finance:read": return "Đọc tài chính"
        case "advisor:read": return "Đọc trợ lý"
        case "advisor:chat": return "Chat trợ lý"
        case "feedback:read": return "Đọc phản hồi"
        case "feedback:write": return "Gửi phản hồi"
        default: return value
        }
    }

    static func creditKind(_ value: String?) -> String {
        guard let value else { return "Giao dịch tín dụng" }
        return display(for: value)
    }

    static func feedbackStatus(_ value: String) -> String {
        switch value {
        case "open": return "Mở"
        case "triaged": return "Đã phân loại"
        case "in_progress": return "Đang xử lý"
        case "fixed": return "Đã xử lý"
        case "rejected": return "Từ chối"
        default: return value
        }
    }
}

struct MPWalletSelector: View {
    let title: String
    let options: [String]
    @Binding var selection: String

    var body: some View {
        Menu {
            ForEach(options, id: \.self) { option in
                Button(MPSelectionLabels.display(for: option)) { selection = option }
            }
        } label: {
            HStack {
                Text(title)
                Spacer()
                Text(MPSelectionLabels.display(for: selection))
                    .foregroundStyle(MPColor.secondary)
                Image(systemName: "chevron.up.chevron.down")
                    .font(MPFont.labelSmall)
            }
            .font(MPFont.body)
            .frame(minHeight: MPMetrics.controlHeight)
            .padding(.horizontal, 12)
            .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
        }
        .foregroundStyle(MPColor.ink)
        .accessibilityLabel("\(title): \(MPSelectionLabels.display(for: selection))")
    }
}

struct MPSelectionOption: Identifiable, Hashable {
    let id: String
    let label: String
}

/// Selector dành cho dữ liệu có identity thật. Không dùng label làm khóa vì
/// người dùng có thể tạo hai ví hoặc danh mục trùng tên.
struct MPOptionSelector: View {
    let title: String
    let options: [MPSelectionOption]
    @Binding var selectionID: String
    var emptyLabel: String = "Chưa chọn"
    var iconName: String = "chevron.right"
    var accessibilityIdentifier: String?
    var isEnabled: Bool = true

    private var selectedLabel: String {
        options.first(where: { $0.id == selectionID })?.label ?? emptyLabel
    }

    var body: some View {
        Menu {
            ForEach(options) { option in
                Button(option.label) { selectionID = option.id }
            }
        } label: {
            MPFormRowLabel(
                title: title,
                iconName: iconName,
                value: selectedLabel,
                isEnabled: isEnabled && !options.isEmpty,
                showsDisclosure: isEnabled && !options.isEmpty
            )
        }
        .foregroundStyle(MPColor.ink)
        .disabled(options.isEmpty || !isEnabled)
        .accessibilityLabel("\(title): \(selectedLabel)")
        .accessibilityIdentifier(accessibilityIdentifier ?? "form-row-\(title)")
    }
}

/// Menu primitive for selectors whose visual label is a reference capsule or
/// another domain surface rather than the standard form-row label.
struct MPMenuSelector<Label: View>: View {
    let options: [MPSelectionOption]
    let onSelect: (String) -> Void
    private let label: () -> Label

    init(
        options: [MPSelectionOption],
        onSelect: @escaping (String) -> Void,
        @ViewBuilder label: @escaping () -> Label
    ) {
        self.options = options
        self.onSelect = onSelect
        self.label = label
    }

    var body: some View {
        Menu {
            ForEach(options) { option in
                Button(option.label) { onSelect(option.id) }
            }
        } label: {
            label()
        }
        .foregroundStyle(MPColor.ink)
    }
}

/// The one wallet filter: it chooses which wallet's data a screen shows. Always full width,
/// so ledgers, reports and lists place it the same way.
struct MPWalletScopeSelector: View {
    static let allID = "__all__"

    let wallets: [WalletModel]
    @Binding var selectionID: String
    /// Label of the "every wallet" choice; nil when the screen must show exactly one wallet.
    var allLabel: String? = "Tổng cộng"
    var accessibilityIdentifier: String = "transaction-wallet-selector"

    private var selectedWallet: WalletModel? {
        wallets.first(where: { $0.id == selectionID })
    }

    private var selectedName: String {
        selectedWallet?.name ?? allLabel ?? "Chọn ví"
    }

    private var options: [MPSelectionOption] {
        (allLabel.map { [MPSelectionOption(id: Self.allID, label: $0)] } ?? [])
            + wallets.map { MPSelectionOption(id: $0.id, label: $0.name) }
    }

    var body: some View {
        MPMenuSelector(options: options) { selectionID = $0 } label: {
            HStack(spacing: 8) {
                walletIcon
                MPText(selectedName, style: .emphasis)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                MPIcon(systemName: "chevron.down", color: MPColor.ink, size: 16)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.buttonCornerRadius))
            .contentShape(Rectangle())
        }
        .accessibilityLabel("Ví: \(selectedName)")
        .accessibilityIdentifier(accessibilityIdentifier)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var walletIcon: some View {
        if let selectedWallet {
            MPWalletScopeGlyph(type: selectedWallet.type)
        } else {
            MPWalletScopeGlyph(type: nil)
        }
    }
}

/// The one way a form asks for a wallet. Standalone fields carry their own surface;
/// inside a grouped card the card already provides it.
struct MPWalletField: View {
    let title: String
    let wallets: [WalletModel]
    @Binding var selectionID: String
    /// An extra first choice such as "all wallets" for fields that allow it.
    var allOption: MPSelectionOption?
    var emptyLabel: String = "Chọn ví"
    var isInGroup: Bool = false
    var isEnabled: Bool = true
    var accessibilityIdentifier: String?

    private var options: [MPSelectionOption] {
        (allOption.map { [$0] } ?? []) + wallets.map { MPSelectionOption(id: $0.id, label: $0.name) }
    }

    private var selectedLabel: String {
        options.first(where: { $0.id == selectionID })?.label ?? emptyLabel
    }

    private var canChoose: Bool { isEnabled && !options.isEmpty }

    var body: some View {
        MPMenuSelector(options: options) { selectionID = $0 } label: {
            MPFormRowLabel(
                title: title,
                iconName: MPReferenceIcon.wallet,
                value: selectedLabel,
                isEnabled: canChoose,
                showsDisclosure: canChoose
            )
            .padding(.horizontal, isInGroup ? 0 : MPMetrics.inputHorizontalPadding)
            .background(isInGroup ? Color.clear : MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
            .overlay {
                // The same outline as the text, amount and date inputs it sits beside.
                if !isInGroup {
                    RoundedRectangle(cornerRadius: MPMetrics.cornerRadius)
                        .stroke(MPColor.line, lineWidth: MPMetrics.inputBorderWidth)
                }
            }
        }
        .disabled(!canChoose)
        .accessibilityLabel("\(title): \(selectedLabel)")
        .accessibilityIdentifier(accessibilityIdentifier ?? "form-row-\(title)")
    }
}

/// Base selector for a boolean product decision that must remain explicit in
/// a review form. The wire value stays a Bool while the UI uses localized
/// labels and the same selector surface as other option fields.
struct MPBooleanSelector: View {
    let title: String
    @Binding var value: Bool
    var trueLabel: String = "Có"
    var falseLabel: String = "Không"

    private var selectionID: Binding<String> {
        Binding(
            get: { value ? "true" : "false" },
            set: { value = $0 == "true" }
        )
    }

    var body: some View {
        MPOptionSelector(
            title: title,
            options: [
                MPSelectionOption(id: "true", label: trueLabel),
                MPSelectionOption(id: "false", label: falseLabel)
            ],
            selectionID: selectionID
        )
    }
}

/// Multi-select selector for relationships that may apply to more than one
/// wallet. An empty selection means "all wallets", matching the API contract.
struct MPMultiOptionSelector: View {
    let title: String
    let options: [MPSelectionOption]
    @Binding var selectionIDs: Set<String>
    var allLabel: String = "Tất cả"

    private var selectedLabel: String {
        if selectionIDs.isEmpty { return allLabel }
        return "Đã chọn \(selectionIDs.count)"
    }

    var body: some View {
        Menu {
            ForEach(options) { option in
                Button {
                    if selectionIDs.contains(option.id) {
                        selectionIDs.remove(option.id)
                    } else {
                        selectionIDs.insert(option.id)
                    }
                } label: {
                    HStack {
                        Text(option.label)
                        Spacer()
                        if selectionIDs.contains(option.id) {
                            Image(systemName: "checkmark")
                        }
                    }
                    .font(MPFont.body)
                }
            }
            if !selectionIDs.isEmpty {
                Divider()
                Button("Bỏ chọn (tất cả ví)") { selectionIDs.removeAll() }
            }
        } label: {
            HStack {
                Text(title)
                Spacer()
                Text(selectedLabel)
                    .foregroundStyle(MPColor.secondary)
                Image(systemName: "checklist")
                    .font(MPFont.labelSmall)
            }
            .font(MPFont.body)
            .frame(minHeight: MPMetrics.controlHeight)
            .padding(.horizontal, 12)
            .background(MPColor.surface, in: RoundedRectangle(cornerRadius: MPMetrics.cornerRadius))
        }
        .foregroundStyle(MPColor.ink)
        .accessibilityLabel("\(title): \(selectedLabel)")
    }
}

struct MPCategoryIconOption: Identifiable, Hashable {
    let id: String
    let label: String
    let systemName: String
    let tone: String
}

enum MPCategoryIconCatalog {
    static let options: [MPCategoryIconOption] = [
        MPCategoryIconOption(id: "tag", label: "Nhãn", systemName: MPIconCatalog.assetName(for: .tag), tone: "categorySlate"),
        MPCategoryIconOption(id: "expense_food", label: "Ăn uống", systemName: "fork.knife", tone: "categoryOrange"),
        MPCategoryIconOption(id: "expense_bills", label: "Hóa đơn", systemName: "receipt", tone: "categoryBlue"),
        MPCategoryIconOption(id: "expense_shopping", label: "Mua sắm", systemName: MPIconCatalog.assetName(for: .shopping), tone: "categoryViolet"),
        MPCategoryIconOption(id: "expense_family", label: "Gia đình", systemName: MPIconCatalog.assetName(for: .family), tone: "categoryRose"),
        MPCategoryIconOption(id: "expense_transport", label: "Di chuyển", systemName: MPIconCatalog.assetName(for: .transport), tone: "categorySky"),
        MPCategoryIconOption(id: "expense_health", label: "Sức khỏe", systemName: MPIconCatalog.assetName(for: .health), tone: "categoryRed"),
        MPCategoryIconOption(id: "expense_entertainment", label: "Giải trí", systemName: MPIconCatalog.assetName(for: .entertainment), tone: "categoryFuchsia"),
        MPCategoryIconOption(id: "expense_savings", label: "Tiết kiệm", systemName: MPIconCatalog.assetName(for: .savings), tone: "categoryLime"),
        MPCategoryIconOption(id: "expense_travel", label: "Du lịch", systemName: "airplane", tone: "categoryCyan")
    ]

    static func option(for key: String) -> MPCategoryIconOption {
        options.first(where: { $0.id == key }) ?? options[0]
    }
}

/// Shared category identity picker. The feature layer owns only the selected
/// API key; presentation, labels, and the reference grid stay in the design
/// system so web/native category forms cannot drift independently.
struct MPCategoryIconSelector: View {
    let title: String
    @Binding var selection: String
    var accessibilityIdentifier: String = "category-icon-selector"
    @State private var isPresented = false

    private var selected: MPCategoryIconOption { MPCategoryIconCatalog.option(for: selection) }

    var body: some View {
        MPButton(style: .secondary, fullWidth: true) {
            isPresented = true
        } label: {
            HStack(spacing: 10) {
                MPTransactionGlyph(systemName: selected.systemName, tone: selected.tone)
                    .scaleEffect(0.72)
                    .frame(width: 34, height: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(MPFont.label)
                    Text(selected.label)
                        .font(MPFont.bodySmall)
                        .foregroundStyle(MPColor.secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(MPFont.labelSmall)
                    .foregroundStyle(MPColor.secondary)
            }
        }
        .accessibilityLabel("\(title): \(selected.label)")
        .accessibilityIdentifier(accessibilityIdentifier)
        .mpFullScreenCover(isPresented: $isPresented) {
            MPCategoryIconPickerSheet(title: title, selection: $selection) {
                isPresented = false
            }
        }
    }
}

private struct MPCategoryIconPickerSheet: View {
    let title: String
    @Binding var selection: String
    let onClose: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MPReferenceScreenHeader(title: "Chọn biểu tượng", closeLabel: "Đóng", onClose: onClose)
                MPSurfaceCard(style: .reference) {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 86), spacing: 12)], spacing: 12) {
                        ForEach(MPCategoryIconCatalog.options) { option in
                            MPButton(
                                style: option.id == selection ? .segmentedSelected : .outline,
                                fullWidth: true,
                                action: {
                                    selection = option.id
                                    onClose()
                                }
                            ) {
                                VStack(spacing: 6) {
                                    MPTransactionGlyph(systemName: option.systemName, tone: option.tone)
                                        .scaleEffect(0.82)
                                        .frame(width: 42, height: 42)
                                    Text(option.label)
                                        .font(MPFont.labelSmall)
                                        .lineLimit(1)
                                }
                            }
                            .accessibilityLabel(option.label)
                            .accessibilityIdentifier("category-icon-\(option.id)")
                        }
                    }
                }
            }
            .padding(MPMetrics.pagePadding)
        }
        .background(MPColor.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) { MPBottomNavigationInset() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Chọn biểu tượng cho \(title)")
    }
}
