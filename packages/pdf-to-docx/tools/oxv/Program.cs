using System;
using System.Linq;
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Validation;

foreach (var path in args)
{
    Console.WriteLine($"=== {System.IO.Path.GetFileName(path)}");
    try
    {
        using OpenXmlPackage doc = path.EndsWith(".pptx", StringComparison.OrdinalIgnoreCase) ? PresentationDocument.Open(path, false) : WordprocessingDocument.Open(path, false);
        foreach (var fv in new[] { FileFormatVersions.Office2010, FileFormatVersions.Microsoft365 })
        {
            var v = new OpenXmlValidator(fv);
            var errs = v.Validate(doc).ToList();
            Console.WriteLine($"-- {fv}: {errs.Count} errors");
            foreach (var g in errs.GroupBy(e => (e.Part?.Uri.ToString() ?? "?") + " | " + e.Id + " | " + e.Description).Take(60))
            {
                var first = g.First();
                Console.WriteLine($"  [{g.Count()}x] {first.Part?.Uri} {first.ErrorType} {first.Id}: {first.Description}");
                Console.WriteLine($"        at {first.Path?.XPath}");
            }
        }
    }
    catch (Exception ex)
    {
        Console.WriteLine($"  OPEN FAILED: {ex.GetType().Name}: {ex.Message}");
    }
}
