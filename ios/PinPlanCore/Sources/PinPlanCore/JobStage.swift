import Foundation

/// Quoting › Approved › Installed › Complete. "Complete" isn't a stored status (older apps and the database are
/// unchanged): it is an installed job whose billing is finished. Same rule as the web's src/lib/jobStage.ts.
public enum JobStage {
    /// At least one invoice, none still a draft, every one paid in full, and every approved quote billed to its total.
    public static func fullyPaid(_ docs: [SalesDoc]) -> Bool {
        let live = docs.filter { $0.deleted != true && $0.status != .void }
        let invoices = live.filter { $0.kind == .invoice }
        if invoices.isEmpty { return false }
        if invoices.contains(where: { $0.status == .draft || $0.balanceDue > 0.005 }) { return false }
        return live.filter { $0.kind == .quote && $0.status == .accepted }.allSatisfy { q in
            invoices.filter { $0.convertedFrom == q.id }.reduce(0) { $0 + $1.total } >= q.total - 0.005
        }
    }

    /// An installed job that is fully paid shows as Complete.
    public static func isComplete(_ status: ProjectStatus, docs: [SalesDoc]) -> Bool {
        status == .installed && fullyPaid(docs)
    }
}
