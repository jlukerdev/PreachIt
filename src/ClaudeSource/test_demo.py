#!/usr/bin/env python3
"""
Test and demonstration script for the sermon indexing system.
Creates sample sermon documents and demonstrates the indexing and search functionality.
"""

import os
import tempfile
import shutil
from pathlib import Path
from docx import Document, Paragraph, TextRun
from sermon_indexer import SermonIndexer
from sermon_search_agent import SermonSearchAgent


def create_sample_sermon_docx(filepath: Path, title: str, content: dict):
    """Create a sample sermon Word document."""
    doc = Document()
    
    # Title
    doc.add_heading(title, 0)
    
    # Introduction
    doc.add_heading('Introduction', 1)
    doc.add_paragraph(content['introduction'])
    
    # Main Points
    doc.add_heading('Main Points', 1)
    for i, point in enumerate(content['main_points'], 1):
        doc.add_heading(f'Point {i}: {point["title"]}', 2)
        doc.add_paragraph(point['content'])
        if 'scripture' in point:
            doc.add_paragraph(f'Scripture: {point["scripture"]}', style='Intense Quote')
    
    # Conclusion
    doc.add_heading('Conclusion', 1)
    doc.add_paragraph(content['conclusion'])
    
    # Save
    doc.save(filepath)
    print(f"Created: {filepath.name}")


def create_sample_sermons(directory: Path):
    """Create a collection of sample sermon documents."""
    
    sermons = [
        {
            'filename': 'Faith_That_Moves_Mountains.docx',
            'title': 'Faith That Moves Mountains',
            'content': {
                'introduction': 'Faith is the foundation of our Christian walk. Today we explore what it means to have faith that can move mountains.',
                'main_points': [
                    {
                        'title': 'What is Faith?',
                        'content': 'Faith is confidence in what we hope for and assurance about what we do not see.',
                        'scripture': 'Hebrews 11:1'
                    },
                    {
                        'title': 'The Power of Faith',
                        'content': 'Jesus tells us that even faith as small as a mustard seed can move mountains. This teaches us that the size of our faith matters less than the object of our faith.',
                        'scripture': 'Matthew 17:20'
                    },
                    {
                        'title': 'Living by Faith',
                        'content': 'We are called to walk by faith, not by sight. This means trusting God even when we cannot see the path ahead.',
                        'scripture': '2 Corinthians 5:7'
                    }
                ],
                'conclusion': 'Let us strengthen our faith through prayer, studying God\'s Word, and trusting in His promises. With faith in Christ, we can overcome any obstacle.'
            }
        },
        {
            'filename': 'The_Gift_of_Grace.docx',
            'title': 'The Gift of Grace',
            'content': {
                'introduction': 'Grace is the unmerited favor of God. It is the greatest gift we can receive, and it changes everything about how we live.',
                'main_points': [
                    {
                        'title': 'Saved by Grace',
                        'content': 'We are saved by grace through faith, not by our own works. This is the foundation of the Gospel.',
                        'scripture': 'Ephesians 2:8-9'
                    },
                    {
                        'title': 'Grace Transforms',
                        'content': 'The grace of God teaches us to say no to ungodliness and live self-controlled, upright lives.',
                        'scripture': 'Titus 2:11-12'
                    },
                    {
                        'title': 'Extending Grace to Others',
                        'content': 'As we have received grace, we are called to extend it to others, forgiving as we have been forgiven.',
                        'scripture': 'Colossians 3:13'
                    }
                ],
                'conclusion': 'Grace is not a license to sin, but the power to live differently. Let us receive God\'s grace with thanksgiving and share it generously with others.'
            }
        },
        {
            'filename': 'Love_One_Another.docx',
            'title': 'Love One Another',
            'content': {
                'introduction': 'Jesus gave us a new commandment: to love one another as He loved us. This love is the mark of true disciples.',
                'main_points': [
                    {
                        'title': 'The Greatest Commandment',
                        'content': 'Love God with all your heart, soul, and mind, and love your neighbor as yourself. All the Law and Prophets hang on these two commandments.',
                        'scripture': 'Matthew 22:37-40'
                    },
                    {
                        'title': 'Love in Action',
                        'content': 'Love is not just words or feelings, but action and truth. We show our love through our deeds.',
                        'scripture': '1 John 3:18'
                    },
                    {
                        'title': 'Perfect Love Drives Out Fear',
                        'content': 'God\'s love for us is perfect, and when we abide in His love, fear has no place in our hearts.',
                        'scripture': '1 John 4:18'
                    }
                ],
                'conclusion': 'Let us love not only in word but in deed and truth. This is how the world will know we are His disciples.'
            }
        },
        {
            'filename': 'The_Power_of_Prayer.docx',
            'title': 'The Power of Prayer',
            'content': {
                'introduction': 'Prayer is our direct line of communication with God. Through prayer, we access His power and presence in our lives.',
                'main_points': [
                    {
                        'title': 'Pray Without Ceasing',
                        'content': 'We are called to maintain a constant attitude of prayer, staying connected to God throughout our day.',
                        'scripture': '1 Thessalonians 5:16-18'
                    },
                    {
                        'title': 'The Prayer of Faith',
                        'content': 'The prayer offered in faith will make the sick person well. There is great power in believing prayer.',
                        'scripture': 'James 5:15'
                    },
                    {
                        'title': 'Praying in God\'s Will',
                        'content': 'When we pray according to God\'s will, we can be confident that He hears us and will answer.',
                        'scripture': '1 John 5:14-15'
                    }
                ],
                'conclusion': 'Make prayer a priority in your life. God is waiting to hear from you and desires to work powerfully in response to your prayers.'
            }
        },
        {
            'filename': 'Finding_Hope_in_Trials.docx',
            'title': 'Finding Hope in Trials',
            'content': {
                'introduction': 'Life brings trials and tribulations, but as believers, we have a hope that sustains us through every storm.',
                'main_points': [
                    {
                        'title': 'Suffering Produces Character',
                        'content': 'We can rejoice in our sufferings because we know that suffering produces perseverance, character, and hope.',
                        'scripture': 'Romans 5:3-5'
                    },
                    {
                        'title': 'God Works All Things for Good',
                        'content': 'In all things, God works for the good of those who love Him. Even our trials serve His purposes.',
                        'scripture': 'Romans 8:28'
                    },
                    {
                        'title': 'Our Present Sufferings',
                        'content': 'Our present sufferings are not worth comparing with the glory that will be revealed in us.',
                        'scripture': 'Romans 8:18'
                    }
                ],
                'conclusion': 'Hold fast to hope in times of trial. God is with you, and He will bring you through victoriously.'
            }
        }
    ]
    
    for sermon in sermons:
        filepath = directory / sermon['filename']
        create_sample_sermon_docx(filepath, sermon['title'], sermon['content'])
    
    print(f"\nCreated {len(sermons)} sample sermon documents in {directory}")


def run_demonstration():
    """Run a complete demonstration of the sermon indexing system."""
    
    print("=" * 70)
    print("SERMON INDEXING SYSTEM DEMONSTRATION")
    print("=" * 70)
    
    # Create temporary directory for sample sermons
    temp_dir = Path(tempfile.mkdtemp(prefix="sermon_demo_"))
    index_file = temp_dir / "sermon_index.json"
    
    try:
        # Step 1: Create sample documents
        print("\n[Step 1] Creating sample sermon documents...")
        print("-" * 70)
        create_sample_sermons(temp_dir)
        
        # Step 2: Index the documents
        print("\n[Step 2] Indexing sermon documents...")
        print("-" * 70)
        indexer = SermonIndexer(str(temp_dir), str(index_file))
        indexer.index_documents()
        
        # Step 3: Show statistics
        print("\n[Step 3] Index Statistics")
        print("-" * 70)
        stats = indexer.get_statistics()
        print(f"Total Documents: {stats['total_documents']}")
        print(f"Total Unique Themes: {stats['total_themes']}")
        print(f"Total Unique Scriptures: {stats['total_scriptures']}")
        
        print("\nTop Themes:")
        for theme, count in stats['top_themes'][:5]:
            print(f"  • {theme}: {count} sermon(s)")
        
        print("\nMost Cited Scriptures:")
        for scripture, count in stats['most_cited_scriptures'][:5]:
            print(f"  • {scripture}: {count} sermon(s)")
        
        # Step 4: Demonstrate search capabilities
        print("\n[Step 4] Search Demonstrations")
        print("-" * 70)
        
        agent = SermonSearchAgent(str(index_file))
        
        # Search by theme
        print("\n▶ Searching for theme 'faith':")
        results = agent.search_by_theme("faith")
        for r in results[:2]:
            print(f"  • {r['filename']}")
            print(f"    Theme: {r['matched_theme']}")
            print(f"    {r['summary'][:100]}...")
        
        # Search by scripture
        print("\n▶ Searching for scripture 'Romans 8':")
        results = agent.search_by_scripture("Romans 8")
        for r in results[:2]:
            print(f"  • {r['filename']}")
            print(f"    Scripture: {r['scripture']}")
            print(f"    Context: {r['context'][:80]}...")
        
        # Natural language search
        print("\n▶ Natural language search: 'sermons about love and grace':")
        result = agent.natural_language_search("sermons about love and grace")
        print(f"  Interpretation: {result['interpretation']['interpretation']}")
        print(f"  Found {result['count']} sermons:")
        for r in result['results'][:2]:
            print(f"    • {r['filename']}")
        
        # Find related sermons
        print("\n▶ Finding sermons related to 'Faith_That_Moves_Mountains.docx':")
        related = agent.get_related_sermons("Faith_That_Moves_Mountains.docx", limit=2)
        for r in related:
            print(f"  • {r['filename']} (similarity score: {r['similarity_score']})")
            print(f"    Shared themes: {', '.join(r['shared_themes'])}")
        
        # Step 5: Show incremental update
        print("\n[Step 5] Testing Incremental Update")
        print("-" * 70)
        print("Running indexer again (should skip unchanged documents)...")
        indexer.index_documents()
        
        print("\n" + "=" * 70)
        print("DEMONSTRATION COMPLETE")
        print("=" * 70)
        print(f"\nSample files location: {temp_dir}")
        print(f"Index file location: {index_file}")
        print("\nTo explore further, you can run:")
        print(f"  python sermon_search_agent.py --index-file {index_file} --list-themes")
        print(f"  python sermon_search_agent.py --index-file {index_file} --query 'your query'")
        print("\nPress Enter to clean up and exit (or Ctrl+C to keep files)...")
        input()
        
    except KeyboardInterrupt:
        print(f"\n\nFiles preserved at: {temp_dir}")
        print("To clean up later, run: rm -rf", temp_dir)
        return
    
    except Exception as e:
        print(f"\nError during demonstration: {e}")
        import traceback
        traceback.print_exc()
    
    finally:
        # Cleanup
        try:
            shutil.rmtree(temp_dir)
            print(f"\nCleaned up temporary files")
        except:
            pass


if __name__ == "__main__":
    # Check if required packages are available
    try:
        import anthropic
    except ImportError:
        print("Error: 'anthropic' package not installed.")
        print("Install it with: pip install anthropic")
        exit(1)
    
    try:
        from docx import Document
    except ImportError:
        print("Error: 'python-docx' package not installed.")
        print("Install it with: pip install python-docx")
        exit(1)
    
    # Check for API key
    if not os.environ.get('ANTHROPIC_API_KEY'):
        print("Error: ANTHROPIC_API_KEY environment variable not set.")
        print("Set it with: export ANTHROPIC_API_KEY='your-api-key'")
        exit(1)
    
    run_demonstration()
